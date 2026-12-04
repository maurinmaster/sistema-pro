const pool = require('../db/connection');

const GUIA_INTERATIVO_URL = '/guia-interativo-muay-thai/';
const CACHE_TTL_MS = 15000;

const DEFAULT_CONFIG = {
    guia_ativo: true,
    balao_aviso_ativo: true,
    balao_versao: 1
};

function toBoolFlag(value, fallback) {
    if (value === undefined || value === null) return Boolean(fallback);
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    const str = String(value).trim().toLowerCase();
    if (['0', 'false', 'nao', 'não', 'off', 'no'].includes(str)) return false;
    if (['1', 'true', 'sim', 'on', 'yes'].includes(str)) return true;
    return Boolean(value);
}

function normalizeGuiaConfig(payload = {}, current = DEFAULT_CONFIG) {
    const base = current && typeof current === 'object' ? current : DEFAULT_CONFIG;
    const guiaAtivo = toBoolFlag(payload.guia_ativo, base.guia_ativo);
    const balaoAvisoAtivo = toBoolFlag(payload.balao_aviso_ativo, base.balao_aviso_ativo);
    const parsedVersao = parseInt(payload.balao_versao ?? base.balao_versao ?? 1, 10);
    const balaoVersao = Number.isInteger(parsedVersao) && parsedVersao >= 1 ? parsedVersao : 1;

    return {
        guia_ativo: guiaAtivo,
        balao_aviso_ativo: balaoAvisoAtivo,
        balao_versao: balaoVersao
    };
}

function shouldShowGuiaBalloon(config, alreadyClicked = false) {
    return Boolean(config?.guia_ativo && config?.balao_aviso_ativo && !alreadyClicked);
}

class GuiaInterativoConfigService {
    constructor() {
        this.tablesEnsured = false;
        this.cache = null;
        this.cacheAt = 0;
    }

    invalidateCache() {
        this.cache = null;
        this.cacheAt = 0;
    }

    async ensureTables() {
        if (this.tablesEnsured) return;
        await pool.query(`
            CREATE TABLE IF NOT EXISTS configuracoes_guia_interativo (
                id INT UNSIGNED PRIMARY KEY DEFAULT 1,
                guia_ativo TINYINT(1) NOT NULL DEFAULT 1,
                balao_aviso_ativo TINYINT(1) NOT NULL DEFAULT 1,
                balao_versao INT UNSIGNED NOT NULL DEFAULT 1,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS guia_interativo_visualizacoes (
                aluno_id BIGINT UNSIGNED NOT NULL,
                balao_versao INT UNSIGNED NOT NULL DEFAULT 1,
                visto_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (aluno_id, balao_versao),
                INDEX idx_guia_visto_versao (balao_versao, visto_em)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        this.tablesEnsured = true;
    }

    async getConfig() {
        if (this.cache && (Date.now() - this.cacheAt) < CACHE_TTL_MS) {
            return { ...this.cache };
        }

        try {
            await this.ensureTables();
            const [rows] = await pool.query(
                'SELECT guia_ativo, balao_aviso_ativo, balao_versao FROM configuracoes_guia_interativo WHERE id = 1 LIMIT 1'
            );
            const normalized = rows.length > 0
                ? normalizeGuiaConfig(rows[0], DEFAULT_CONFIG)
                : { ...DEFAULT_CONFIG };
            this.cache = normalized;
            this.cacheAt = Date.now();
            return { ...normalized };
        } catch (err) {
            console.warn('[GuiaInterativoConfig] Aviso ao ler configuração (usando padrão):', err.message);
            return { ...DEFAULT_CONFIG };
        }
    }

    async saveConfig(payload = {}) {
        const current = await this.getConfig();
        const normalized = normalizeGuiaConfig(payload, current);

        await this.ensureTables();
        await pool.query(
            `INSERT INTO configuracoes_guia_interativo (id, guia_ativo, balao_aviso_ativo, balao_versao)
             VALUES (1, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                guia_ativo = VALUES(guia_ativo),
                balao_aviso_ativo = VALUES(balao_aviso_ativo),
                balao_versao = VALUES(balao_versao)`,
            [
                normalized.guia_ativo ? 1 : 0,
                normalized.balao_aviso_ativo ? 1 : 0,
                normalized.balao_versao
            ]
        );

        this.cache = normalized;
        this.cacheAt = Date.now();
        return { ...normalized };
    }

    async resetViews() {
        const current = await this.getConfig();
        const nextVersao = Math.max(1, Number(current.balao_versao || 1) + 1);
        const nextCfg = {
            ...current,
            balao_aviso_ativo: true,
            balao_versao: nextVersao
        };

        await this.ensureTables();
        await pool.query(
            `INSERT INTO configuracoes_guia_interativo (id, guia_ativo, balao_aviso_ativo, balao_versao)
             VALUES (1, ?, 1, ?)
             ON DUPLICATE KEY UPDATE
                guia_ativo = VALUES(guia_ativo),
                balao_aviso_ativo = 1,
                balao_versao = VALUES(balao_versao)`,
            [nextCfg.guia_ativo ? 1 : 0, nextVersao]
        );
        await pool.query('DELETE FROM guia_interativo_visualizacoes WHERE balao_versao < ?', [nextVersao]);

        this.cache = nextCfg;
        this.cacheAt = Date.now();
        return { ...nextCfg };
    }

    async hasAlunoClicked(alunoId, balaoVersao = null) {
        const aid = parseInt(alunoId, 10);
        if (!Number.isInteger(aid) || aid <= 0) return false;

        try {
            await this.ensureTables();
            const versao = balaoVersao || (await this.getConfig()).balao_versao;
            const [rows] = await pool.query(
                'SELECT 1 FROM guia_interativo_visualizacoes WHERE aluno_id = ? AND balao_versao = ? LIMIT 1',
                [aid, versao]
            );
            return rows.length > 0;
        } catch {
            return false;
        }
    }

    async markAlunoClicked(alunoId, balaoVersao = null) {
        const aid = parseInt(alunoId, 10);
        if (!Number.isInteger(aid) || aid <= 0) return false;

        try {
            await this.ensureTables();
            const versao = balaoVersao || (await this.getConfig()).balao_versao;
            await pool.query(
                'INSERT IGNORE INTO guia_interativo_visualizacoes (aluno_id, balao_versao) VALUES (?, ?)',
                [aid, versao]
            );
            return true;
        } catch (err) {
            console.warn('[GuiaInterativoConfig] Aviso ao registrar clique do aluno no guia:', err.message);
            return false;
        }
    }

    async getStats(balaoVersao = null) {
        try {
            await this.ensureTables();
            const versao = balaoVersao || (await this.getConfig()).balao_versao;
            const [rows] = await pool.query(
                'SELECT COUNT(*) AS total FROM guia_interativo_visualizacoes WHERE balao_versao = ?',
                [versao]
            );
            return {
                total_visualizacoes: Number(rows[0]?.total || 0)
            };
        } catch {
            return { total_visualizacoes: 0 };
        }
    }

    async getAlunoGuiaState(alunoId) {
        const cfg = await this.getConfig();
        const jaClicou = await this.hasAlunoClicked(alunoId, cfg.balao_versao);
        return {
            guia_ativo: cfg.guia_ativo,
            balao_aviso_ativo: cfg.balao_aviso_ativo,
            balao_versao: cfg.balao_versao,
            usuario_ja_clicou: jaClicou,
            mostrar_balao: shouldShowGuiaBalloon(cfg, jaClicou),
            url: GUIA_INTERATIVO_URL
        };
    }
}

const guiaInterativoConfigService = new GuiaInterativoConfigService();

module.exports = {
    GUIA_INTERATIVO_URL,
    DEFAULT_CONFIG,
    normalizeGuiaConfig,
    shouldShowGuiaBalloon,
    GuiaInterativoConfigService,
    guiaInterativoConfigService
};
