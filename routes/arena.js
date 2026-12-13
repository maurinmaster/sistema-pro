const express = require('express');
const pool = require('../db/connection');
const { authenticateToken, authorizeRoles } = require('../middlewares/auth');
const rpgEvaluationService = require('../services/rpgEvaluationService');
const { resolveOrRestoreUpload } = require('../services/uploadStorage');
const {
    ARENA_URL,
    REVENGE_WIN_BONUS_POINTS,
    mapRpgToFighterStats,
    computeFighterPower,
    calculateMatchRankingPoints,
    evaluateChallengeEligibility,
    classifyRevengeMatch,
    deriveAiProfile,
    generateTrainingTip,
    resolveWikiRecommendation,
    validateMatchResultPayload,
    arenaCombatService
} = require('../services/arenaCombatService');
const {
    MASTERY_TITLES,
    createEmptyCareer,
    calculateBountyBonus,
    applyGhostDnaToAi,
    evaluateMasteryTitles,
    evaluateUnlockedCosmetics,
    buildTowerLadder,
    arenaPersistenceService
} = require('../services/arenaPersistenceService');

const adminRouter = express.Router();
const alunoRouter = express.Router();

const GLOVE_COLOR_MAP = {
    padrao: '#ef4444',
    rubro_pro: '#b91c1c',
    gold_champion: '#f59e0b',
    dark_elite: '#475569'
};

function resolveGloveColor(avatarLuva) {
    return GLOVE_COLOR_MAP[String(avatarLuva || '').trim()] || '#ef4444';
}

function sanitizePhotoUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 500) return null;
    if (/[\s"'<>]/.test(trimmed)) return null;
    if (trimmed.startsWith('/uploads/')) {
        if (trimmed.includes('..') || trimmed.includes('//')) return null;
        return trimmed;
    }
    if (/^https:\/\/[^\s"'<>]+$/i.test(trimmed)) {
        return trimmed;
    }
    return null;
}

async function resolvePhotoUrlMap(rawUrls = []) {
    const cleanUrls = Array.from(new Set(rawUrls.map(sanitizePhotoUrl).filter(Boolean)));
    const map = new Map();
    if (cleanUrls.length === 0) return map;

    await Promise.all(cleanUrls.map(async (url) => {
        if (url.startsWith('/uploads/alunos/')) {
            const resolved = await resolveOrRestoreUpload(url).catch(() => null);
            map.set(url, resolved ? url : null);
        } else {
            map.set(url, url);
        }
    }));
    return map;
}

function resolveArenaActor(req) {
    if (!req.user) return { alunoId: null, isStaff: false };
    const cargo = String(req.user.cargo || '').toLowerCase();
    if (cargo === 'aluno') {
        const ownId = parseInt(req.user.aluno_id || req.user.id, 10);
        return { alunoId: (!Number.isNaN(ownId) && ownId > 0) ? ownId : null, isStaff: false };
    }
    if (['admin', 'professor', 'recepcao'].includes(cargo)) {
        const rawTarget = req.query?.aluno_id ?? req.body?.aluno_id;
        const parsed = parseInt(rawTarget, 10);
        return {
            alunoId: (!Number.isNaN(parsed) && parsed > 0) ? parsed : null,
            isStaff: true
        };
    }
    return { alunoId: null, isStaff: false };
}

function formatFighterResponse(alunoRow, rpgNormalized, options = {}) {
    const graduacaoOrdem = options.graduacaoOrdem !== undefined
        ? Number(options.graduacaoOrdem || 0)
        : Number(alunoRow.prajied_ordem || 0);
    const stats = mapRpgToFighterStats(rpgNormalized, {
        ...options,
        graduacaoOrdem
    });
    const fullName = String(alunoRow.nome_completo || 'Atleta').trim();
    const firstName = fullName.split(/\s+/)[0] || 'Atleta';
    const shortName = fullName.split(/\s+/).slice(0, 2).join(' ') || firstName;

    return {
        id: Number(alunoRow.id),
        nome_completo: fullName,
        primeiro_nome: firstName,
        nome_curto: shortName,
        prajied_nome: alunoRow.prajied_nome || 'Iniciante',
        prajied_ordem: graduacaoOrdem,
        prajied_cor: alunoRow.prajied_cor || '#e2e8f0',
        prajied_cor_sec: alunoRow.prajied_cor_sec || alunoRow.prajied_cor || '#e2e8f0',
        luva_id: alunoRow.avatar_luva || 'padrao',
        luva_cor: resolveGloveColor(alunoRow.avatar_luva),
        tom_pele: alunoRow.avatar_tom || 'branca',
        cabelo: alunoRow.avatar_cabelo || null,
        genero: alunoRow.genero || 'M',
        titulo_ativo: alunoRow.titulo_ativo || 'Atleta PRO COMBATE',
        foto_url: sanitizePhotoUrl(options.fotoUrl !== undefined ? options.fotoUrl : alunoRow.foto_perfil_url),
        poder_combate: computeFighterPower({ ...stats, prajied_ordem: graduacaoOrdem }),
        ...stats
    };
}

async function fetchLatestRpgByAlunoIds(alunoIds = []) {
    const cleanIds = Array.from(new Set(alunoIds.map(id => parseInt(id, 10)).filter(id => Number.isInteger(id) && id > 0)));
    const map = new Map();
    if (cleanIds.length === 0) return map;

    const placeholders = cleanIds.map(() => '?').join(', ');
    const [rows] = await pool.query(`
        SELECT aad.id, aad.aluno_id, aad.data_avaliacao, aad.modelo_avaliacao, aad.apto_sparring,
               aad.score_inteligencia, aad.score_destreza, aad.score_agilidade,
               aad.score_forca, aad.score_vitalidade, aad.score_total,
               aad.rank_combate, aad.rank_titulo, aad.criterios_json,
               aad.nota_clinch, aad.nota_socos, aad.nota_chutes, aad.nota_postura,
               aad.nota_clinch_sparring, aad.nota_condicionamento, aad.observacoes
        FROM aluno_avaliacoes_desempenho aad
        WHERE aad.aluno_id IN (${placeholders})
          AND (LOWER(TRIM(aad.modelo_avaliacao)) = 'rpg' OR LOWER(TRIM(aad.modelo_avaliacao)) LIKE 'rpg_%')
        ORDER BY aad.data_avaliacao DESC, aad.id DESC
    `, cleanIds);

    for (const row of rows) {
        const aid = Number(row.aluno_id);
        if (!map.has(aid)) {
            const normalized = rpgEvaluationService.normalizeRpgRow(row);
            if (normalized && normalized.is_rpg) {
                map.set(aid, normalized);
            }
        }
    }
    return map;
}

async function fetchAlunoWithBelt(alunoId) {
    const [rows] = await pool.query(`
        SELECT a.id, a.nome_completo, a.genero, a.avatar_tom, a.avatar_cabelo, a.avatar_luva, a.titulo_ativo, a.foto_perfil_url,
               COALESCE(ap.aceitar_desafios, 1) AS aceitar_desafios,
               gn.nome AS prajied_nome,
               gn.ordem_hierarquica AS prajied_ordem,
               gn.cor_hex_primaria AS prajied_cor,
               gn.cor_hex_secundaria AS prajied_cor_sec
        FROM alunos a
        LEFT JOIN arena_preferencias_aluno ap ON ap.aluno_id = a.id
        LEFT JOIN aluno_graduacoes ag ON ag.id = (
            SELECT ag2.id
            FROM aluno_graduacoes ag2
            WHERE ag2.aluno_id = a.id AND ag2.atual = 1
            ORDER BY ag2.id DESC
            LIMIT 1
        )
        LEFT JOIN graduacoes_niveis gn ON gn.id = ag.graduacao_nivel_id
        WHERE a.id = ? AND a.status != 'inativo' AND a.deleted_at IS NULL
        LIMIT 1
    `, [alunoId]);
    return rows[0] || null;
}

async function fetchAttendanceStatsByAlunoIds(alunoIds = []) {
    const cleanIds = Array.from(new Set(alunoIds.map(id => parseInt(id, 10)).filter(id => Number.isInteger(id) && id > 0)));
    const map = new Map();
    if (cleanIds.length === 0) return map;
    try {
        const placeholders = cleanIds.map(() => '?').join(', ');
        const [rows] = await pool.query(`
            SELECT aluno_id,
                   COUNT(*) AS checkins_30d,
                   MAX(CASE WHEN data_hora_checkin >= DATE_SUB(NOW(), INTERVAL 2 DAY) THEN 1 ELSE 0 END) AS recente_2d
            FROM checkins
            WHERE aluno_id IN (${placeholders})
              AND status = 'aprovado'
              AND data_hora_checkin >= DATE_SUB(NOW(), INTERVAL 30 DAY)
            GROUP BY aluno_id
        `, cleanIds);
        for (const r of rows) {
            map.set(Number(r.aluno_id), {
                emRitmoTreino: Number(r.recente_2d || 0) > 0,
                checkins30d: Number(r.checkins_30d || 0)
            });
        }
    } catch {
        // fail-safe se tabela/permissão não existir
    }
    return map;
}

async function fetchCompletedMissionsByAlunoIds(alunoIds = []) {
    const cleanIds = Array.from(new Set(alunoIds.map(id => parseInt(id, 10)).filter(id => Number.isInteger(id) && id > 0)));
    const map = new Map();
    if (cleanIds.length === 0) return map;
    try {
        const placeholders = cleanIds.map(() => '?').join(', ');
        const [rows] = await pool.query(`
            SELECT aluno_id, COUNT(*) AS concluidas
            FROM aluno_missoes
            WHERE aluno_id IN (${placeholders})
              AND status = 'concluida'
            GROUP BY aluno_id
        `, cleanIds);
        for (const r of rows) {
            map.set(Number(r.aluno_id), Number(r.concluidas || 0));
        }
    } catch {
        // fail-safe se tabela ainda não existir
    }
    return map;
}

async function hasApprovedCheckinInLastDays(alunoId, days) {
    const aid = parseInt(alunoId, 10);
    const numDays = parseInt(days, 10);
    if (!Number.isInteger(aid) || aid <= 0 || !Number.isInteger(numDays) || numDays <= 0) {
        return true;
    }
    try {
        const cutoff = new Date(Date.now() - numDays * 86400000);
        const [rows] = await pool.query(`
            SELECT 1
            FROM checkins
            WHERE aluno_id = ?
              AND status = 'aprovado'
              AND data_hora_checkin >= ?
            LIMIT 1
        `, [aid, cutoff]);
        return rows.length > 0;
    } catch {
        return true;
    }
}

async function fetchSeasonRankingRows(periodoRankingDias = 30, limit = 10) {
    const days = Math.max(7, Math.min(90, Number(periodoRankingDias || 30)));
    const safeLimit = Math.max(1, Math.min(20, parseInt(limit, 10) || 10));
    const rankingCutoff = new Date(Date.now() - days * 86400000);
    const [rows] = await pool.query(`
        SELECT
            a.id AS aluno_id,
            a.nome_completo,
            a.foto_perfil_url,
            gn.nome AS prajied_nome,
            gn.cor_hex_primaria AS prajied_cor,
            SUM(ap.pontos_ganhos) AS pontos_ranking,
            SUM(CASE WHEN ap.vencedor_id = a.id THEN 1 ELSE 0 END) AS vitorias,
            SUM(CASE WHEN ap.vencedor_id != a.id THEN 1 ELSE 0 END) AS derrotas,
            COUNT(*) AS total_lutas
        FROM (
            SELECT
                desafiante_id AS atleta_id,
                CASE WHEN vencedor_lado = 'desafiante' THEN desafiante_id ELSE oponente_id END AS vencedor_id,
                COALESCE(pontos_desafiante, CASE WHEN vencedor_lado = 'desafiante' THEN 10 ELSE 0 END) AS pontos_ganhos
            FROM arena_partidas
            WHERE oponente_tipo = 'aluno' AND oponente_id IS NOT NULL
              AND created_at >= ?
            UNION ALL
            SELECT
                oponente_id AS atleta_id,
                CASE WHEN vencedor_lado = 'desafiante' THEN desafiante_id ELSE oponente_id END AS vencedor_id,
                COALESCE(pontos_oponente, CASE WHEN vencedor_lado = 'oponente' THEN 6 ELSE 0 END) AS pontos_ganhos
            FROM arena_partidas
            WHERE oponente_tipo = 'aluno' AND oponente_id IS NOT NULL
              AND created_at >= ?
        ) AS ap
        JOIN alunos a ON a.id = ap.atleta_id AND a.deleted_at IS NULL AND a.status != 'inativo'
        LEFT JOIN aluno_graduacoes ag ON ag.id = (
            SELECT ag2.id FROM aluno_graduacoes ag2
            WHERE ag2.aluno_id = a.id AND ag2.atual = 1
            ORDER BY ag2.id DESC LIMIT 1
        )
        LEFT JOIN graduacoes_niveis gn ON gn.id = ag.graduacao_nivel_id
        GROUP BY a.id, a.nome_completo, a.foto_perfil_url, gn.nome, gn.cor_hex_primaria
        ORDER BY pontos_ranking DESC, vitorias DESC, derrotas ASC, total_lutas DESC, a.nome_completo ASC
        LIMIT ?
    `, [rankingCutoff, rankingCutoff, safeLimit]);
    return rows;
}

async function fetchActiveColleagueRows(excludeAlunoId = null) {
    const aid = parseInt(excludeAlunoId, 10);
    const hasExclude = Number.isInteger(aid) && aid > 0;
    const [rows] = await pool.query(`
        SELECT a.id, a.nome_completo, a.genero, a.avatar_tom, a.avatar_cabelo, a.avatar_luva, a.titulo_ativo, a.foto_perfil_url,
               COALESCE(ap.aceitar_desafios, 1) AS aceitar_desafios,
               gn.nome AS prajied_nome,
               gn.ordem_hierarquica AS prajied_ordem,
               gn.cor_hex_primaria AS prajied_cor,
               gn.cor_hex_secundaria AS prajied_cor_sec
        FROM alunos a
        LEFT JOIN arena_preferencias_aluno ap ON ap.aluno_id = a.id
        LEFT JOIN aluno_graduacoes ag ON ag.id = (
            SELECT ag2.id
            FROM aluno_graduacoes ag2
            WHERE ag2.aluno_id = a.id AND ag2.atual = 1
            ORDER BY ag2.id DESC
            LIMIT 1
        )
        LEFT JOIN graduacoes_niveis gn ON gn.id = ag.graduacao_nivel_id
        WHERE a.status != 'inativo'
          AND a.deleted_at IS NULL
          AND COALESCE(ap.aceitar_desafios, 1) = 1
          ${hasExclude ? 'AND a.id != ?' : ''}
        ORDER BY a.nome_completo ASC
        LIMIT 80
    `, hasExclude ? [aid] : []);
    return rows;
}

function getTitleLabelById(titleId) {
    if (!titleId) return null;
    const found = MASTERY_TITLES.find(t => t.id === titleId);
    return found ? found.nome : null;
}

function buildSparringBotProfile(playerProfile) {
    const p = playerProfile?.pilares_base || playerProfile?.pilares || { inteligencia: 1, destreza: 1, agilidade: 1, forca: 1, vitalidade: 1 };
    const avg = (Number(p.inteligencia || 1) + Number(p.destreza || 1) + Number(p.agilidade || 1) + Number(p.forca || 1) + Number(p.vitalidade || 1)) / 5;
    const clampBot = (val) => Math.max(1, Math.min(18, Number(val.toFixed(1))));
    const botGradOrdem = Math.max(1, Math.min(11, Number(playerProfile?.prajied_ordem || 1)));
    const botRow = {
        is_rpg: true,
        pilares: {
            inteligencia: clampBot(avg),
            destreza: clampBot(avg + 0.5),
            agilidade: clampBot(avg),
            forca: clampBot(avg + 0.5),
            vitalidade: clampBot(avg + 1)
        }
    };
    const stats = mapRpgToFighterStats(botRow, { graduacaoOrdem: botGradOrdem });
    return {
        id: null,
        nome_completo: 'Mestre Sombra (Sparring IA)',
        primeiro_nome: 'Sombra',
        nome_curto: 'Mestre Sombra',
        prajied_nome: 'Sparring do Tatame',
        prajied_ordem: botGradOrdem,
        prajied_cor: '#f59e0b',
        prajied_cor_sec: '#ef4444',
        luva_id: 'dark_elite',
        luva_cor: '#f59e0b',
        tom_pele: 'negra',
        genero: 'M',
        titulo_ativo: 'Sparring Oficial',
        ...stats
    };
}

function buildWeeklyBossProfile(cfg = {}) {
    const lvl = Math.max(10, Math.min(20, Number(cfg.boss_nivel || 15)));
    const weekIdx = Math.floor(Date.now() / (7 * 24 * 60 * 60 * 1000));
    const isTankWeek = weekIdx % 2 === 0;
    const bossName = String(cfg.boss_nome || 'Mestre Sombra — Desafio da Semana').trim();

    const botRow = {
        is_rpg: true,
        arquetipo: isTankWeek
            ? { id: 'tanque_de_pressao', titulo: 'Tanque de Pressão', cor: '#ef4444' }
            : { id: 'estrategista_cirurgico', titulo: 'Estrategista Cirúrgico', cor: '#a855f7' },
        pilares: {
            inteligencia: isTankWeek ? Math.max(10, lvl - 1) : Math.min(20, lvl + 1),
            destreza: isTankWeek ? Math.max(10, lvl - 1) : Math.min(20, lvl + 1),
            agilidade: Math.min(20, lvl),
            forca: isTankWeek ? Math.min(20, lvl + 1) : Math.max(10, lvl - 1),
            vitalidade: Math.min(20, lvl + 1)
        }
    };
    const bossGradOrdem = Math.max(4, Math.min(10, Math.round(lvl / 2)));
    const stats = mapRpgToFighterStats(botRow, { graduacaoOrdem: bossGradOrdem });
    return {
        id: null,
        is_boss_semanal: true,
        boss_nivel: lvl,
        prajied_ordem: bossGradOrdem,
        nome_completo: bossName,
        primeiro_nome: bossName.split(/\s+/)[0] || 'Boss',
        nome_curto: bossName.split(/\s+/).slice(0, 2).join(' '),
        prajied_nome: `Boss Semanal Nv.${lvl}`,
        prajied_cor: '#dc2626',
        prajied_cor_sec: '#ffe34d',
        luva_id: 'dark_elite',
        luva_cor: '#dc2626',
        tom_pele: 'negra',
        cabelo: 'cabelo-homem-2.png',
        genero: 'M',
        show_mongkon: true,
        titulo_ativo: 'Desafio do Professor',
        ...stats
    };
}

// =========================================================================
// ROTAS ADMINISTRATIVAS (/api/arena)
// =========================================================================

// GET /api/arena/config - Lê configuração atual da Arena, estatísticas, cinturão e Hall da Fama
adminRouter.get('/config', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        await Promise.all([
            arenaCombatService.ensureTables(),
            arenaPersistenceService.ensureTables()
        ]);
        const [cfg, stats, beltState, hallDaFama] = await Promise.all([
            arenaCombatService.getConfig(),
            arenaCombatService.getAdminStats(),
            arenaPersistenceService.getBeltState(),
            arenaPersistenceService.getHallOfFame(10)
        ]);
        res.json({
            success: true,
            data: {
                ...cfg,
                ...stats,
                cinturao: beltState,
                hall_da_fama: hallDaFama,
                url: ARENA_URL
            }
        });
    } catch (err) {
        console.error('[ArenaAdmin] Erro ao consultar configuração:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao consultar configuração da Arena.' });
    }
});

// PUT /api/arena/config - Habilita/desabilita a Arena e ajusta regras (apenas admin)
adminRouter.put('/config', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    try {
        if (!req.body || typeof req.body !== 'object') {
            return res.status(400).json({ success: false, error: 'Payload inválido.' });
        }
        const saved = await arenaCombatService.saveConfig(req.body);
        const [stats, beltState, hallDaFama] = await Promise.all([
            arenaCombatService.getAdminStats(),
            arenaPersistenceService.getBeltState(),
            arenaPersistenceService.getHallOfFame(10)
        ]);
        res.json({
            success: true,
            message: 'Configurações da Arena 8-Bit atualizadas!',
            data: {
                ...saved,
                ...stats,
                cinturao: beltState,
                hall_da_fama: hallDaFama,
                url: ARENA_URL
            }
        });
    } catch (err) {
        console.error('[ArenaAdmin] Erro ao salvar configuração:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao salvar configuração da Arena.' });
    }
});

// POST /api/arena/temporadas/encerrar - Arquiva o pódio atual no Hall da Fama permanente (apenas admin)
adminRouter.post('/temporadas/encerrar', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    try {
        await Promise.all([
            arenaCombatService.ensureTables(),
            arenaPersistenceService.ensureTables()
        ]);
        const cfg = await arenaCombatService.getConfig();
        const rankingRows = await fetchSeasonRankingRows(cfg.periodo_ranking_dias, 10);
        const result = await arenaPersistenceService.archiveSeason({
            temporadaNome: req.body?.temporada_nome,
            periodoDias: cfg.periodo_ranking_dias,
            rankingRows,
            encerradaPor: req.user?.nome || 'Administrador'
        });
        if (!result.ok) {
            return res.status(400).json({ success: false, error: result.error });
        }
        const hallDaFama = await arenaPersistenceService.getHallOfFame(10);
        res.status(201).json({
            success: true,
            message: `Temporada "${result.temporada_nome}" arquivada no Hall da Fama!`,
            data: {
                id: result.id,
                temporada_nome: result.temporada_nome,
                hall_da_fama: hallDaFama
            }
        });
    } catch (err) {
        console.error('[ArenaAdmin] Erro ao encerrar temporada:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao encerrar temporada da Arena.' });
    }
});

// =========================================================================
// ROTAS DO ALUNO (/api/aluno/arena)
// =========================================================================

// GET /api/aluno/arena/lobby - Carrega ficha do jogador, colegas desafiáveis, revanches e ranking
alunoRouter.get('/lobby', authenticateToken, async (req, res) => {
    try {
        await Promise.all([
            arenaCombatService.ensureTables(),
            arenaPersistenceService.ensureTables()
        ]);
        const cfg = await arenaCombatService.getConfig();
        if (!cfg.arena_ativo) {
            return res.json({
                success: true,
                data: {
                    arena_ativo: false,
                    limite_diario_lutas: cfg.limite_diario_lutas
                }
            });
        }

        const { alunoId, isStaff } = resolveActorOrFallback(req);
        if (!alunoId && !isStaff) {
            return res.status(401).json({ success: false, error: 'Atleta não autenticado.' });
        }

        const [beltState, hallDaFama, towerLeaderboard] = await Promise.all([
            arenaPersistenceService.getBeltState(),
            arenaPersistenceService.getHallOfFame(10),
            arenaPersistenceService.getTowerLeaderboard(10)
        ]);

        let playerProfile;
        let aceitarDesafios = true;
        let playerAttendance = { emRitmoTreino: false, checkins30d: 0 };

        if (alunoId) {
            const alunoRow = await fetchAlunoWithBelt(alunoId);
            if (!alunoRow) {
                return res.status(404).json({ success: false, error: 'Aluno não encontrado ou inativo.' });
            }
            aceitarDesafios = Boolean(alunoRow.aceitar_desafios);
            const [rpgMap, attendanceMap, missionsMap, playerPhotoMap] = await Promise.all([
                fetchLatestRpgByAlunoIds([alunoId]),
                fetchAttendanceStatsByAlunoIds([alunoId]),
                fetchCompletedMissionsByAlunoIds([alunoId]),
                resolvePhotoUrlMap([alunoRow.foto_perfil_url])
            ]);
            playerAttendance = attendanceMap.get(alunoId) || { emRitmoTreino: false, checkins30d: 0 };
            const playerPhotoKey = sanitizePhotoUrl(alunoRow.foto_perfil_url);
            playerProfile = formatFighterResponse(alunoRow, rpgMap.get(alunoId) || null, {
                emRitmoTreino: playerAttendance.emRitmoTreino,
                checkins30d: playerAttendance.checkins30d,
                missoesConcluidas: missionsMap.get(alunoId) || 0,
                fotoUrl: playerPhotoKey ? (playerPhotoMap.get(playerPhotoKey) || null) : null
            });
        } else {
            // Pré-visualização de professor/admin sem ?aluno_id=
            const staffStats = mapRpgToFighterStats({
                is_rpg: true,
                pilares: { inteligencia: 14, destreza: 14, agilidade: 13, forca: 14, vitalidade: 14 }
            }, { emRitmoTreino: true, graduacaoOrdem: 5 });
            playerProfile = {
                id: 0,
                nome_completo: req.user.nome || 'Mestre (Visualização)',
                primeiro_nome: String(req.user.nome || 'Mestre').split(/\s+/)[0],
                nome_curto: String(req.user.nome || 'Mestre').split(/\s+/).slice(0, 2).join(' '),
                prajied_nome: 'Instrutor',
                prajied_ordem: 5,
                prajied_cor: '#f59e0b',
                prajied_cor_sec: '#ef4444',
                luva_id: 'gold_champion',
                luva_cor: '#f59e0b',
                tom_pele: 'branca',
                cabelo: 'cabelo-homem-2.png',
                genero: 'M',
                show_mongkon: true,
                titulo_ativo: 'Visualização Admin',
                foto_url: null,
                poder_combate: computeFighterPower(staffStats),
                ...staffStats
            };
        }

        const colleagueRows = await fetchActiveColleagueRows(alunoId);
        const colleagueIds = colleagueRows.map(c => Number(c.id));
        const allCareerIds = alunoId ? [alunoId, ...colleagueIds] : colleagueIds;

        const [
            colleaguesRpgMap,
            colleaguesAttMap,
            colleaguesMisMap,
            colleaguePhotoMap,
            careerMap,
            h2hResult,
            lutasHoje,
            todayByOpponentMap,
            hasRecentCheckin
        ] = await Promise.all([
            fetchLatestRpgByAlunoIds(colleagueIds),
            fetchAttendanceStatsByAlunoIds(colleagueIds),
            fetchCompletedMissionsByAlunoIds(colleagueIds),
            resolvePhotoUrlMap(colleagueRows.map(c => c.foto_perfil_url)),
            arenaPersistenceService.getCareerMapByAlunoIds(allCareerIds),
            alunoId ? arenaPersistenceService.getHeadToHeadMap(alunoId) : Promise.resolve({ h2h: new Map(), maiorRivalId: null }),
            alunoId ? arenaCombatService.countTodayMatches(alunoId) : Promise.resolve(0),
            alunoId ? arenaCombatService.getTodayMatchesByOpponentMap(alunoId) : Promise.resolve(new Map()),
            (alunoId && Number(cfg.exigir_checkin_dias || 0) > 0)
                ? hasApprovedCheckinInLastDays(alunoId, cfg.exigir_checkin_dias)
                : Promise.resolve(true)
        ]);

        const playerCareer = alunoId ? (careerMap.get(alunoId) || createEmptyCareer(alunoId)) : createEmptyCareer(0);
        const playerIsBelt = Boolean(alunoId && beltState.campeao_aluno_id === alunoId);

        const isStaffPreview = Boolean(isStaff && !alunoId);

        // Desafios recebidos e cruzamento com respostas posteriores (para classificar revanches reais)
        let revRows = [];
        let classifiedRevMap = new Map();
        const pendingRevengeMap = new Map();

        if (alunoId) {
            const [fetchedRevRows] = await pool.query(`
                SELECT ap.id, ap.desafiante_id, ap.vencedor_lado, ap.rounds_desafiante, ap.rounds_oponente,
                       ap.desafio_revanche_visto, ap.created_at,
                       a.nome_completo AS desafiante_nome,
                       a.foto_perfil_url AS desafiante_foto_url,
                       gn.nome AS prajied_nome,
                       gn.cor_hex_primaria AS prajied_cor
                FROM arena_partidas ap
                JOIN alunos a ON a.id = ap.desafiante_id AND a.deleted_at IS NULL
                LEFT JOIN aluno_graduacoes ag ON ag.id = (
                    SELECT ag2.id FROM aluno_graduacoes ag2
                    WHERE ag2.aluno_id = a.id AND ag2.atual = 1
                    ORDER BY ag2.id DESC LIMIT 1
                )
                LEFT JOIN graduacoes_niveis gn ON gn.id = ag.graduacao_nivel_id
                WHERE ap.oponente_id = ?
                  AND ap.oponente_tipo = 'aluno'
                ORDER BY ap.id DESC
                LIMIT 15
            `, [alunoId]);
            revRows = fetchedRevRows;

            const revChallengerIds = [...new Set(revRows.map(r => Number(r.desafiante_id)).filter(id => id > 0))];
            const repliesByOppId = new Map();
            if (revChallengerIds.length > 0) {
                const placeholders = revChallengerIds.map(() => '?').join(', ');
                const [replyRows] = await pool.query(
                    `SELECT id, oponente_id, vencedor_lado, rounds_desafiante, rounds_oponente, created_at
                     FROM arena_partidas
                     WHERE desafiante_id = ?
                       AND oponente_id IN (${placeholders})
                       AND oponente_tipo = 'aluno'
                     ORDER BY id ASC`,
                    [alunoId, ...revChallengerIds]
                );
                for (const rep of replyRows) {
                    const oid = Number(rep.oponente_id);
                    if (!repliesByOppId.has(oid)) repliesByOppId.set(oid, []);
                    repliesByOppId.get(oid).push(rep);
                }
            }

            const autoHealIds = [];
            for (const r of revRows) {
                const incomingId = Number(r.id);
                const did = Number(r.desafiante_id);
                const oppReplies = repliesByOppId.get(did) || [];
                const replyMatch = oppReplies.find(rep => Number(rep.id) > incomingId) || null;
                const classified = classifyRevengeMatch(r, replyMatch);
                classifiedRevMap.set(incomingId, classified);

                if (replyMatch && !Number(r.desafio_revanche_visto)) {
                    autoHealIds.push(incomingId);
                }

                if (classified.pendente) {
                    const existingPending = pendingRevengeMap.get(did);
                    if (!existingPending || classified.bonus_revanche > existingPending.bonus_revanche) {
                        pendingRevengeMap.set(did, {
                            bonus_revanche: classified.bonus_revanche,
                            fantasma_perdeu: !classified.voce_venceu_fantasma,
                            placar: classified.placar
                        });
                    }
                }
            }

            if (autoHealIds.length > 0) {
                const healPlaceholders = autoHealIds.map(() => '?').join(', ');
                pool.query(
                    `UPDATE arena_partidas SET desafio_revanche_visto = 1
                     WHERE id IN (${healPlaceholders}) AND oponente_id = ? AND desafio_revanche_visto = 0`,
                    [...autoHealIds, alunoId]
                ).catch(healErr => console.warn('[ArenaAluno] Aviso ao auto-curar revanche respondida:', healErr?.message));
            }
        }

        const adversarios = colleagueRows.map(row => {
            const aid = Number(row.id);
            const att = colleaguesAttMap.get(aid) || { emRitmoTreino: false, checkins30d: 0 };
            const photoKey = sanitizePhotoUrl(row.foto_perfil_url);
            const prof = formatFighterResponse(row, colleaguesRpgMap.get(aid) || null, {
                emRitmoTreino: att.emRitmoTreino,
                checkins30d: att.checkins30d,
                missoesConcluidas: colleaguesMisMap.get(aid) || 0,
                fotoUrl: photoKey ? (colleaguePhotoMap.get(photoKey) || null) : null
            });
            const oppCareer = careerMap.get(aid) || createEmptyCareer(aid);
            const baseAi = deriveAiProfile(prof);
            const aiWithDna = applyGhostDnaToAi(baseAi, oppCareer);
            const winPreview = calculateMatchRankingPoints(playerProfile, prof, true, { oponenteTipo: 'aluno' });
            const bountyBonus = calculateBountyBonus(oppCareer.streak_atual || 0);
            const lutasHojeContra = todayByOpponentMap.get(aid) || 0;
            const h2hRecord = h2hResult.h2h.get(aid) || { vitorias: 0, derrotas: 0, total: 0 };
            const pendingRevInfo = pendingRevengeMap.get(aid) || null;
            const elig = evaluateChallengeEligibility({
                cfg,
                playerProfile,
                opponentProfile: prof,
                oponenteTipo: 'aluno',
                lutasHojeTotal: lutasHoje,
                lutasHojeContraOponente: lutasHojeContra,
                hasRecentCheckin,
                isStaffPreview,
                hasPendingRevenge: Boolean(pendingRevInfo)
            });
            return {
                ...prof,
                estilo_ia: aiWithDna.estilo_label,
                dna_label: aiWithDna.dna_label,
                pontos_se_vencer: winPreview.pontos_desafiante,
                bounty_bonus: bountyBonus,
                streak_atual: Number(oppCareer.streak_atual || 0),
                is_belt_holder: beltState.campeao_aluno_id === aid,
                short_equipado: oppCareer.short_equipado || 'padrao',
                titulo_arena_equipado: getTitleLabelById(oppCareer.titulo_arena_equipado),
                h2h: h2hRecord,
                is_maior_rival: h2hResult.maiorRivalId === aid,
                revanche_pendente: Boolean(pendingRevInfo),
                revanche_bonus: pendingRevInfo ? pendingRevInfo.bonus_revanche : 0,
                lutas_hoje_contra: lutasHojeContra,
                pode_desafiar_hoje: elig.allowed,
                codigo_bloqueio: elig.allowed ? null : elig.code,
                motivo_bloqueio: elig.allowed ? null : elig.error
            };
        });

        // Estatísticas do jogador, revanches recebidas e ranking configurável
        let minhasEstatisticas = { vitorias: 0, derrotas: 0, lutas: 0 };
        let revanches = [];

        if (alunoId) {
            const [statsRows] = await pool.query(`
                SELECT
                    SUM(CASE
                        WHEN (desafiante_id = ? AND vencedor_lado = 'desafiante')
                          OR (oponente_id = ? AND vencedor_lado = 'oponente') THEN 1
                        ELSE 0
                    END) AS vitorias,
                    SUM(CASE
                        WHEN (desafiante_id = ? AND vencedor_lado = 'oponente')
                          OR (oponente_id = ? AND vencedor_lado = 'desafiante') THEN 1
                        ELSE 0
                    END) AS derrotas
                FROM arena_partidas
                WHERE (desafiante_id = ? OR oponente_id = ?)
                  AND oponente_tipo = 'aluno'
            `, [alunoId, alunoId, alunoId, alunoId, alunoId, alunoId]);

            const vit = Number(statsRows[0]?.vitorias || 0);
            const der = Number(statsRows[0]?.derrotas || 0);
            minhasEstatisticas = { vitorias: vit, derrotas: der, lutas: vit + der };

            const missingRevRpgIds = revRows
                .map(r => Number(r.desafiante_id))
                .filter(id => id > 0 && !colleaguesRpgMap.has(id));
            const [revPhotoMap, extraRevRpgMap] = await Promise.all([
                resolvePhotoUrlMap(revRows.map(r => r.desafiante_foto_url)),
                missingRevRpgIds.length > 0 ? fetchLatestRpgByAlunoIds(missingRevRpgIds) : Promise.resolve(new Map())
            ]);
            revanches = revRows.map(r => {
                const incomingId = Number(r.id);
                const did = Number(r.desafiante_id);
                const photoKey = sanitizePhotoUrl(r.desafiante_foto_url);
                const lutasHojeContra = todayByOpponentMap.get(did) || 0;
                const oppEval = colleaguesRpgMap.has(did) || extraRevRpgMap.has(did);
                const classified = classifiedRevMap.get(incomingId) || classifyRevengeMatch(r, null);
                const elig = evaluateChallengeEligibility({
                    cfg,
                    playerProfile,
                    opponentProfile: { avaliado_pelo_professor: oppEval },
                    oponenteTipo: 'aluno',
                    lutasHojeTotal: lutasHoje,
                    lutasHojeContraOponente: lutasHojeContra,
                    hasRecentCheckin,
                    isStaffPreview,
                    hasPendingRevenge: pendingRevengeMap.has(did)
                });
                return {
                    id: incomingId,
                    desafiante_id: did,
                    desafiante_nome: r.desafiante_nome,
                    desafiante_foto_url: photoKey ? (revPhotoMap.get(photoKey) || null) : null,
                    prajied_nome: r.prajied_nome || 'Iniciante',
                    prajied_cor: r.prajied_cor || '#e2e8f0',
                    status_revanche: classified.status_revanche,
                    pendente: classified.pendente,
                    visto: !classified.pendente,
                    bonus_revanche: classified.bonus_revanche,
                    voce_venceu_fantasma: classified.voce_venceu_fantasma,
                    placar: classified.placar,
                    resposta_venceu: classified.resposta_venceu,
                    resposta_placar: classified.resposta_placar,
                    resposta_em: classified.resposta_em,
                    created_at: r.created_at,
                    lutas_hoje_contra: lutasHojeContra,
                    pode_desafiar_hoje: elig.allowed,
                    codigo_bloqueio: elig.allowed ? null : elig.code,
                    motivo_bloqueio: elig.allowed ? null : elig.error
                };
            });

            const statusPriority = {
                pendente_derrota: 0,
                pendente_defesa: 1,
                vingada: 2,
                respondida_derrota: 3,
                vista: 4
            };
            revanches.sort((a, b) => {
                const pa = statusPriority[a.status_revanche] ?? 9;
                const pb = statusPriority[b.status_revanche] ?? 9;
                if (pa !== pb) return pa - pb;
                return b.id - a.id;
            });
        }

        // Ranking da Temporada (período configurável em dias - apenas lutas entre alunos)
        const periodoRankingDias = Math.max(7, Math.min(90, Number(cfg.periodo_ranking_dias || 30)));
        const rankingRows = await fetchSeasonRankingRows(periodoRankingDias, 10);

        const [rankingPhotoMap, beltPhotoMap, towerPhotoMap] = await Promise.all([
            resolvePhotoUrlMap(rankingRows.map(r => r.foto_perfil_url)),
            beltState.campeao?.foto_perfil_url ? resolvePhotoUrlMap([beltState.campeao.foto_perfil_url]) : Promise.resolve(new Map()),
            resolvePhotoUrlMap(towerLeaderboard.map(t => t.foto_perfil_url))
        ]);

        // Vencedores do Desafio do Professor (Boss Semanal) nos últimos 7 dias
        let bossWinnersSet = new Set();
        let bossVencedoresSemana = [];
        try {
            const [bossRows] = await pool.query(`
                SELECT ap.desafiante_id AS aluno_id, a.nome_completo, COUNT(*) AS vitorias_boss
                FROM arena_partidas ap
                JOIN alunos a ON a.id = ap.desafiante_id AND a.deleted_at IS NULL
                WHERE ap.oponente_tipo = 'boss_semanal'
                  AND ap.vencedor_lado = 'desafiante'
                  AND ap.created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)
                GROUP BY ap.desafiante_id, a.nome_completo
                ORDER BY vitorias_boss DESC, a.nome_completo ASC
                LIMIT 15
            `);
            bossWinnersSet = new Set(bossRows.map(b => Number(b.aluno_id)));
            bossVencedoresSemana = bossRows.map(b => ({
                aluno_id: Number(b.aluno_id),
                nome_curto: String(b.nome_completo || 'Atleta').trim().split(/\s+/).slice(0, 2).join(' '),
                vitorias_boss: Number(b.vitorias_boss || 1)
            }));
        } catch {
            // fail-safe se tabela/enum ainda estiver em migração
        }

        const ranking = rankingRows.map((r, idx) => {
            const photoKey = sanitizePhotoUrl(r.foto_perfil_url);
            return {
                posicao: idx + 1,
                aluno_id: Number(r.aluno_id),
                nome_curto: String(r.nome_completo || 'Atleta').trim().split(/\s+/).slice(0, 2).join(' '),
                foto_url: photoKey ? (rankingPhotoMap.get(photoKey) || null) : null,
                prajied_nome: r.prajied_nome || 'Iniciante',
                prajied_cor: r.prajied_cor || '#e2e8f0',
                pontos_ranking: Number(r.pontos_ranking || 0),
                vitorias: Number(r.vitorias || 0),
                derrotas: Number(r.derrotas || 0),
                total_lutas: Number(r.total_lutas || 0),
                venceu_boss_semana: bossWinnersSet.has(Number(r.aluno_id))
            };
        });

        const bossProfile = cfg.boss_ativo ? buildWeeklyBossProfile(cfg) : null;

        const maestriaTitulos = evaluateMasteryTitles(playerCareer);
        const cosmeticos = evaluateUnlockedCosmetics(playerCareer, {
            vitorias: minhasEstatisticas.vitorias,
            checkins30d: playerAttendance.checkins30d,
            isBeltHolder: playerIsBelt
        });

        playerProfile = {
            ...playerProfile,
            short_equipado: playerCareer.short_equipado || 'padrao',
            ringue_equipado: playerCareer.ringue_equipado || 'tatame',
            titulo_arena_equipado: playerCareer.titulo_arena_equipado || null,
            titulo_arena_label: getTitleLabelById(playerCareer.titulo_arena_equipado),
            frase_vitoria: playerCareer.frase_vitoria || null,
            streak_atual: Number(playerCareer.streak_atual || 0),
            melhor_streak: Number(playerCareer.melhor_streak || 0),
            is_belt_holder: playerIsBelt,
            torre_melhor_andar: Number(playerCareer.torre_melhor_andar || 0),
            torre_melhor_tempo_seg: Number(playerCareer.torre_melhor_tempo_seg || 0),
            medalhas_temporada: playerCareer.medalhas_temporada || [],
            maestria_titulos: maestriaTitulos,
            cosmeticos
        };

        const beltChampionOut = beltState.campeao
            ? {
                ...beltState.campeao,
                foto_url: beltState.campeao.foto_perfil_url
                    ? (beltPhotoMap.get(sanitizePhotoUrl(beltState.campeao.foto_perfil_url)) || null)
                    : null,
                defesas: beltState.defesas,
                conquistado_em: beltState.conquistado_em
            }
            : null;

        const rankingTorre = towerLeaderboard.map(t => ({
            ...t,
            foto_url: t.foto_perfil_url ? (towerPhotoMap.get(sanitizePhotoUrl(t.foto_perfil_url)) || null) : null
        }));

        res.json({
            success: true,
            data: {
                arena_ativo: true,
                is_staff_preview: isStaff && !alunoId,
                player: playerProfile,
                aceitar_desafios: aceitarDesafios,
                quota: {
                    lutas_hoje: lutasHoje,
                    limite_diario: cfg.limite_diario_lutas,
                    restantes_hoje: Math.max(0, cfg.limite_diario_lutas - lutasHoje)
                },
                regras: {
                    limite_diario_lutas: cfg.limite_diario_lutas,
                    limite_lutas_por_oponente_dia: cfg.limite_lutas_por_oponente_dia,
                    permitir_sparring_ia: Boolean(cfg.permitir_sparring_ia),
                    exigir_avaliacao_rpg: Boolean(cfg.exigir_avaliacao_rpg),
                    permitir_desafiar_sem_avaliacao: Boolean(cfg.permitir_desafiar_sem_avaliacao),
                    exigir_checkin_dias: cfg.exigir_checkin_dias,
                    periodo_ranking_dias: periodoRankingDias,
                    has_recent_checkin: hasRecentCheckin
                },
                cinturao: beltChampionOut,
                maior_rival_id: h2hResult.maiorRivalId,
                boss_semanal: {
                    ativo: Boolean(cfg.boss_ativo),
                    nome: cfg.boss_nome,
                    nivel: cfg.boss_nivel,
                    profile: bossProfile,
                    estilo_ia: bossProfile ? deriveAiProfile(bossProfile).estilo_label : null,
                    vencido_esta_semana: alunoId ? bossWinnersSet.has(alunoId) : false,
                    vencedores_semana: bossVencedoresSemana
                },
                minhas_estatisticas: minhasEstatisticas,
                adversarios,
                revanches,
                ranking,
                ranking_torre: rankingTorre,
                hall_da_fama: hallDaFama
            }
        });
    } catch (err) {
        console.error('[ArenaAluno] Erro ao carregar lobby:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao carregar lobby da Arena.' });
    }
});

function resolveActorOrFallback(req) {
    return resolveArenaActor(req);
}

// POST /api/aluno/arena/preferencias - Aluno decide se aceita desafios na Arena
alunoRouter.post('/preferencias', authenticateToken, async (req, res) => {
    try {
        const { alunoId } = resolveArenaActor(req);
        if (!alunoId) {
            return res.status(400).json({ success: false, error: 'Aluno não identificado.' });
        }
        const aceitar = req.body?.aceitar_desafios !== false && req.body?.aceitar_desafios !== 0 && req.body?.aceitar_desafios !== 'false';
        await arenaCombatService.ensureTables();
        await pool.query(
            `INSERT INTO arena_preferencias_aluno (aluno_id, aceitar_desafios)
             VALUES (?, ?)
             ON DUPLICATE KEY UPDATE aceitar_desafios = VALUES(aceitar_desafios)`,
            [alunoId, aceitar ? 1 : 0]
        );
        res.json({
            success: true,
            data: { aceitar_desafios: aceitar },
            message: aceitar ? 'Desafios ativados no seu perfil da Arena.' : 'Seu perfil foi ocultado da lista de desafios.'
        });
    } catch (err) {
        console.error('[ArenaAluno] Erro ao salvar preferência:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao salvar preferência da Arena.' });
    }
});

// POST /api/aluno/arena/iniciar - Gera sessão de combate segura com os atributos reais dos lutadores
alunoRouter.post('/iniciar', authenticateToken, async (req, res) => {
    try {
        await arenaCombatService.ensureTables();
        const cfg = await arenaCombatService.getConfig();
        if (!cfg.arena_ativo) {
            return res.status(403).json({ success: false, error: 'A Arena 8-Bit está desativada pela administração.' });
        }

        const { alunoId, isStaff } = resolveArenaActor(req);
        if (!alunoId && !isStaff) {
            return res.status(401).json({ success: false, error: 'Atleta não autenticado.' });
        }

        const rawTipo = req.body?.oponente_tipo;
        const oponenteTipo = rawTipo === 'sparring_ia'
            ? 'sparring_ia'
            : (rawTipo === 'boss_semanal' ? 'boss_semanal' : 'aluno');
        const rawOponenteId = parseInt(req.body?.oponente_id, 10);

        let playerProfile;
        const effectiveDesafianteId = alunoId || 0;
        const isStaffPreview = Boolean(isStaff && !alunoId);
        let lutasHoje = 0;
        let hasRecentCheckin = true;

        if (alunoId) {
            const [alunoRow, todayMatches, recentCheckin] = await Promise.all([
                fetchAlunoWithBelt(alunoId),
                arenaCombatService.countTodayMatches(alunoId),
                Number(cfg.exigir_checkin_dias || 0) > 0
                    ? hasApprovedCheckinInLastDays(alunoId, cfg.exigir_checkin_dias)
                    : Promise.resolve(true)
            ]);
            lutasHoje = todayMatches;
            hasRecentCheckin = recentCheckin;
            if (!alunoRow) {
                return res.status(404).json({ success: false, error: 'Aluno não encontrado ou inativo.' });
            }
            const [rpgMap, attendanceMap, missionsMap] = await Promise.all([
                fetchLatestRpgByAlunoIds([alunoId]),
                fetchAttendanceStatsByAlunoIds([alunoId]),
                fetchCompletedMissionsByAlunoIds([alunoId])
            ]);
            const att = attendanceMap.get(alunoId) || { emRitmoTreino: false, checkins30d: 0 };
            playerProfile = formatFighterResponse(alunoRow, rpgMap.get(alunoId) || null, {
                emRitmoTreino: att.emRitmoTreino,
                checkins30d: att.checkins30d,
                missoesConcluidas: missionsMap.get(alunoId) || 0
            });
        } else {
            const staffStats = mapRpgToFighterStats({
                is_rpg: true,
                pilares: { inteligencia: 14, destreza: 14, agilidade: 13, forca: 14, vitalidade: 14 }
            }, { emRitmoTreino: true, graduacaoOrdem: 5 });
            playerProfile = {
                id: 0,
                nome_completo: req.user.nome || 'Mestre (Visualização)',
                primeiro_nome: 'Mestre',
                nome_curto: 'Mestre',
                prajied_nome: 'Instrutor',
                prajied_ordem: 5,
                prajied_cor: '#f59e0b',
                prajied_cor_sec: '#ef4444',
                luva_id: 'gold_champion',
                luva_cor: '#f59e0b',
                tom_pele: 'branca',
                cabelo: 'cabelo-homem-2.png',
                genero: 'M',
                show_mongkon: true,
                titulo_ativo: 'Visualização Admin',
                ...staffStats
            };
        }

        let opponentProfile;
        let lutasHojeContraOponente = 0;
        if (oponenteTipo === 'sparring_ia') {
            opponentProfile = buildSparringBotProfile(playerProfile);
        } else if (oponenteTipo === 'boss_semanal') {
            opponentProfile = cfg.boss_ativo ? buildWeeklyBossProfile(cfg) : null;
        } else {
            if (Number.isNaN(rawOponenteId) || rawOponenteId <= 0) {
                return res.status(400).json({ success: false, error: 'Selecione um colega válido para desafiar.' });
            }
            if (alunoId && rawOponenteId === alunoId) {
                return res.status(400).json({ success: false, error: 'Você não pode desafiar a si mesmo. Use o Sparring IA!' });
            }
            const oponenteRow = await fetchAlunoWithBelt(rawOponenteId);
            if (!oponenteRow) {
                return res.status(404).json({ success: false, error: 'Adversário não encontrado ou inativo.' });
            }
            if (!oponenteRow.aceitar_desafios) {
                return res.status(403).json({ success: false, error: 'Este atleta desativou o recebimento de desafios.' });
            }
            const [opRpgMap, opAttMap, opMisMap, oppTodayCount] = await Promise.all([
                fetchLatestRpgByAlunoIds([rawOponenteId]),
                fetchAttendanceStatsByAlunoIds([rawOponenteId]),
                fetchCompletedMissionsByAlunoIds([rawOponenteId]),
                alunoId ? arenaCombatService.countTodayMatchesAgainstOpponent(alunoId, rawOponenteId) : Promise.resolve(0)
            ]);
            lutasHojeContraOponente = oppTodayCount;
            const opAtt = opAttMap.get(rawOponenteId) || { emRitmoTreino: false, checkins30d: 0 };
            opponentProfile = formatFighterResponse(oponenteRow, opRpgMap.get(rawOponenteId) || null, {
                emRitmoTreino: opAtt.emRitmoTreino,
                checkins30d: opAtt.checkins30d,
                missoesConcluidas: opMisMap.get(rawOponenteId) || 0
            });
        }

        let pendingRevengeRow = null;
        if (oponenteTipo === 'aluno' && alunoId) {
            const [revPendingRows] = await pool.query(
                `SELECT id, vencedor_lado, rounds_desafiante, rounds_oponente, created_at
                 FROM arena_partidas
                 WHERE oponente_id = ? AND desafiante_id = ? AND oponente_tipo = 'aluno' AND desafio_revanche_visto = 0
                 ORDER BY id DESC LIMIT 1`,
                [alunoId, rawOponenteId]
            );
            pendingRevengeRow = revPendingRows[0] || null;
        }

        const eligibility = evaluateChallengeEligibility({
            cfg,
            playerProfile,
            opponentProfile,
            oponenteTipo,
            lutasHojeTotal: lutasHoje,
            lutasHojeContraOponente,
            hasRecentCheckin,
            isStaffPreview,
            hasPendingRevenge: Boolean(pendingRevengeRow)
        });
        if (!eligibility.allowed) {
            return res.status(eligibility.status || 403).json({
                success: false,
                code: eligibility.code,
                error: eligibility.error
            });
        }

        const revancheContext = pendingRevengeRow ? {
            partida_origem_id: Number(pendingRevengeRow.id),
            fantasma_perdeu: pendingRevengeRow.vencedor_lado === 'desafiante',
            placar_anterior: `${Number(pendingRevengeRow.rounds_oponente || 0)} x ${Number(pendingRevengeRow.rounds_desafiante || 0)}`,
            bonus_elegivel: pendingRevengeRow.vencedor_lado === 'desafiante' ? REVENGE_WIN_BONUS_POINTS : 0
        } : null;

        await arenaCombatService.ensureTables();
        await arenaPersistenceService.ensureTables();
        const idsToLoad = [alunoId, oponenteTipo === 'aluno' ? opponentProfile.id : null].filter(id => Number.isInteger(id) && id > 0);
        const [careerMap, beltState] = await Promise.all([
            arenaPersistenceService.getCareerMapByAlunoIds(idsToLoad),
            arenaPersistenceService.getBeltState()
        ]);
        const pCareer = alunoId ? (careerMap.get(alunoId) || createEmptyCareer(alunoId)) : createEmptyCareer(0);
        const oCareer = (oponenteTipo === 'aluno' && opponentProfile?.id)
            ? (careerMap.get(opponentProfile.id) || createEmptyCareer(opponentProfile.id))
            : null;

        playerProfile = {
            ...playerProfile,
            short_equipado: pCareer.short_equipado || 'padrao',
            ringue_equipado: pCareer.ringue_equipado || 'tatame',
            titulo_arena_label: getTitleLabelById(pCareer.titulo_arena_equipado),
            frase_vitoria: pCareer.frase_vitoria || null,
            streak_atual: Number(pCareer.streak_atual || 0),
            is_belt_holder: Boolean(alunoId && beltState.campeao_aluno_id === alunoId)
        };

        if (opponentProfile) {
            opponentProfile = {
                ...opponentProfile,
                short_equipado: oCareer?.short_equipado || (opponentProfile.short_equipado || 'padrao'),
                titulo_arena_label: getTitleLabelById(oCareer?.titulo_arena_equipado) || opponentProfile.titulo_ativo,
                streak_atual: Number(oCareer?.streak_atual || 0),
                is_belt_holder: Boolean(oponenteTipo === 'aluno' && opponentProfile.id && beltState.campeao_aluno_id === opponentProfile.id)
            };
        }

        const baseAi = deriveAiProfile(opponentProfile);
        const aiProfile = oponenteTipo === 'aluno' ? applyGhostDnaToAi(baseAi, oCareer) : baseAi;
        const session = arenaCombatService.createMatchSession({
            desafianteId: effectiveDesafianteId,
            oponenteId: oponenteTipo === 'aluno' ? opponentProfile.id : null,
            oponenteTipo,
            playerProfile,
            opponentProfile,
            revancheContext
        });
        await arenaCombatService.saveSessionPersistent(session);

        res.setHeader('Cache-Control', 'no-store');
        res.json({
            success: true,
            data: {
                match_token: session.match_token,
                player: playerProfile,
                opponent: opponentProfile,
                ai_profile: aiProfile,
                revanche: revancheContext
            }
        });
    } catch (err) {
        console.error('[ArenaAluno] Erro ao iniciar combate:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao iniciar combate na Arena.' });
    }
});

// POST /api/aluno/arena/finalizar - Valida sessão e registra resultado e dica de treino
alunoRouter.post('/finalizar', authenticateToken, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store');
        await arenaCombatService.ensureTables();
        const { alunoId, isStaff } = resolveArenaActor(req);
        if (!alunoId && !isStaff) {
            return res.status(401).json({ success: false, error: 'Atleta não autenticado.' });
        }

        const effectiveDesafianteId = alunoId || 0;
        const resolvedSession = await arenaCombatService.resolveOrConsumeSessionPersistent(
            req.body?.match_token,
            effectiveDesafianteId
        );
        if (resolvedSession.alreadyCompleted && resolvedSession.cachedResult) {
            return res.json({ success: true, data: resolvedSession.cachedResult });
        }
        const pendingSession = resolvedSession.session;
        const validation = validateMatchResultPayload(req.body || {}, pendingSession);
        if (!validation.valid) {
            return res.status(400).json({ success: false, error: validation.error });
        }

        const d = validation.data;
        const dicaTreino = generateTrainingTip(pendingSession.player_profile, pendingSession.opponent_profile, d.venceu);
        const wikiSugestao = resolveWikiRecommendation(pendingSession.player_profile, pendingSession.opponent_profile, d.venceu);
        const bossVencidoAgora = Boolean(pendingSession.oponente_tipo === 'boss_semanal' && d.venceu);
        const rankingCalc = calculateMatchRankingPoints(
            pendingSession.player_profile,
            pendingSession.opponent_profile,
            d.venceu,
            { oponenteTipo: pendingSession.oponente_tipo }
        );
        const bountyBonus = (pendingSession.oponente_tipo === 'aluno' && d.venceu)
            ? calculateBountyBonus(pendingSession.opponent_profile?.streak_atual || 0)
            : 0;
        const revancheBonus = (pendingSession.oponente_tipo === 'aluno' && d.venceu && Number(pendingSession.revanche_context?.bonus_elegivel || 0) > 0)
            ? Number(pendingSession.revanche_context.bonus_elegivel)
            : 0;
        const pontosTotaisGanhos = rankingCalc.pontos_desafiante + bountyBonus + revancheBonus;

        let partidaId = null;
        let lutasHoje = 0;
        let beltTransition = { changed: false, evento: null };
        let careerResult = { career: null, novos_titulos: [] };
        const cfg = await arenaCombatService.getConfig();

        if (alunoId) {
            await arenaCombatService.ensureTables();
        await arenaPersistenceService.ensureTables();
            const [ins] = await pool.query(`
                INSERT INTO arena_partidas
                    (desafiante_id, oponente_id, oponente_tipo, vencedor_lado, rounds_desafiante, rounds_oponente,
                     duracao_segundos, parries, checks, combos, counters, dodges, perfect_rounds,
                     criticos, especiais_usados, dano_causado, pontos_desafiante, pontos_oponente, bounty_bonus)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `, [
                alunoId,
                pendingSession.oponente_id,
                pendingSession.oponente_tipo,
                d.vencedor_lado,
                d.rounds_desafiante,
                d.rounds_oponente,
                d.duracao_segundos,
                d.parries,
                d.checks,
                d.combos,
                d.counters,
                d.dodges,
                d.perfect_rounds,
                d.criticos,
                d.especiais_usados,
                d.dano_causado,
                pontosTotaisGanhos,
                rankingCalc.pontos_oponente,
                bountyBonus
            ]);
            partidaId = ins.insertId;

            if (pendingSession.oponente_tipo === 'aluno' && pendingSession.oponente_id) {
                await pool.query(
                    `UPDATE arena_partidas
                     SET desafio_revanche_visto = 1
                     WHERE oponente_id = ? AND desafiante_id = ? AND oponente_tipo = 'aluno' AND desafio_revanche_visto = 0`,
                    [alunoId, pendingSession.oponente_id]
                ).catch(err => console.warn('[ArenaAluno] Aviso ao marcar revanche como vista:', err?.message));
            }

            [careerResult, beltTransition, lutasHoje] = await Promise.all([
                arenaPersistenceService.recordMatchCareerUpdate({
                    alunoId,
                    oponenteId: pendingSession.oponente_id,
                    oponenteTipo: pendingSession.oponente_tipo,
                    venceu: d.venceu,
                    telemetry: d
                }),
                arenaPersistenceService.applyBeltMatchResult({
                    desafianteId: alunoId,
                    oponenteId: pendingSession.oponente_id,
                    venceu: d.venceu,
                    oponenteTipo: pendingSession.oponente_tipo
                }),
                arenaCombatService.countTodayMatches(alunoId)
            ]);
        }

        let podeLutarNovamenteContraOponente = false;
        if (alunoId && pendingSession.oponente_tipo === 'aluno' && pendingSession.oponente_id) {
            const oppTodayAfter = await arenaCombatService.countTodayMatchesAgainstOpponent(alunoId, pendingSession.oponente_id);
            const perOppLimit = Number(cfg.limite_lutas_por_oponente_dia ?? 1);
            podeLutarNovamenteContraOponente = lutasHoje < Number(cfg.limite_diario_lutas || 10)
                && (perOppLimit <= 0 || oppTodayAfter < perOppLimit);
        } else {
            podeLutarNovamenteContraOponente = isStaff || lutasHoje < Number(cfg.limite_diario_lutas || 10);
        }

        const revancheResultado = pendingSession.revanche_context ? {
            concluida: true,
            venceu: d.venceu,
            fantasma_perdeu_antes: Boolean(pendingSession.revanche_context.fantasma_perdeu),
            placar_anterior: pendingSession.revanche_context.placar_anterior,
            placar_revanche: `${d.rounds_desafiante} x ${d.rounds_oponente}`,
            oponente_nome: pendingSession.opponent_profile?.nome_curto || 'Adversário',
            bonus_pontos: revancheBonus
        } : null;

        const responseData = {
            partida_id: partidaId,
            venceu: d.venceu,
            boss_vencido_agora: bossVencidoAgora,
            pontos_ranking_ganhos: pontosTotaisGanhos,
            bounty_bonus: bountyBonus,
            revanche_bonus: revancheBonus,
            revanche_resultado: revancheResultado,
            categoria_pontuacao: rankingCalc.categoria,
            motivo_pontuacao: rankingCalc.motivo,
            cinturao_evento: beltTransition?.evento || null,
            streak_atual: Number(careerResult.career?.streak_atual || 0),
            novos_titulos: careerResult.novos_titulos || [],
            dica_treino: dicaTreino,
            wiki_sugestao: wikiSugestao,
            lutas_hoje: lutasHoje,
            limite_diario: cfg.limite_diario_lutas,
            restantes_hoje: Math.max(0, cfg.limite_diario_lutas - lutasHoje),
            pode_lutar_novamente_contra_oponente: podeLutarNovamenteContraOponente
        };

        await arenaCombatService.storeSessionResultPersistent(
            req.body?.match_token,
            effectiveDesafianteId,
            responseData
        );

        res.json({
            success: true,
            data: responseData
        });
    } catch (err) {
        console.error('[ArenaAluno] Erro ao finalizar combate:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao registrar resultado do combate.' });
    }
});

// POST /api/aluno/arena/revanches/marcar-vistas - Marca uma defesa/aviso específico ou todas as defesas vencidas como vistas
alunoRouter.post('/revanches/marcar-vistas', authenticateToken, async (req, res) => {
    try {
        const { alunoId } = resolveArenaActor(req);
        if (!alunoId) {
            return res.status(401).json({ success: false, error: 'Atleta não autenticado.' });
        }
        await arenaCombatService.ensureTables();

        const rawPartidaId = req.body?.partida_id;
        if (rawPartidaId !== undefined && rawPartidaId !== null && rawPartidaId !== '') {
            const partidaId = parseInt(rawPartidaId, 10);
            if (!Number.isInteger(partidaId) || partidaId <= 0) {
                return res.status(400).json({ success: false, error: 'Identificador da partida inválido.' });
            }
            const [result] = await pool.query(
                `UPDATE arena_partidas
                 SET desafio_revanche_visto = 1
                 WHERE id = ? AND oponente_id = ? AND oponente_tipo = 'aluno'`,
                [partidaId, alunoId]
            );
            return res.json({
                success: true,
                atualizadas: Number(result?.affectedRows || 0),
                message: 'Aviso de desafio marcado como ciente.'
            });
        }

        const [result] = await pool.query(
            `UPDATE arena_partidas
             SET desafio_revanche_visto = 1
             WHERE oponente_id = ? AND oponente_tipo = 'aluno' AND vencedor_lado = 'oponente' AND desafio_revanche_visto = 0`,
            [alunoId]
        );
        res.json({
            success: true,
            atualizadas: Number(result?.affectedRows || 0),
            message: 'Defesas vencidas marcadas como vistas.'
        });
    } catch (err) {
        console.error('[ArenaAluno] Erro ao marcar revanches como vistas:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao atualizar avisos de revanche.' });
    }
});

// POST /api/aluno/arena/personalizar - Salva Short, Ringue, Título de Maestria e Frase de Vitória desbloqueados
alunoRouter.post('/personalizar', authenticateToken, async (req, res) => {
    try {
        const { alunoId } = resolveArenaActor(req);
        if (!alunoId) {
            return res.status(401).json({ success: false, error: 'Atleta não autenticado.' });
        }

        await arenaCombatService.ensureTables();
        await arenaPersistenceService.ensureTables();
        const [careerMap, attendanceMap, beltState, statsRows] = await Promise.all([
            arenaPersistenceService.getCareerMapByAlunoIds([alunoId]),
            fetchAttendanceStatsByAlunoIds([alunoId]),
            arenaPersistenceService.getBeltState(),
            pool.query(`
                SELECT SUM(CASE WHEN (desafiante_id = ? AND vencedor_lado = 'desafiante') OR (oponente_id = ? AND vencedor_lado = 'oponente') THEN 1 ELSE 0 END) AS vitorias
                FROM arena_partidas
                WHERE (desafiante_id = ? OR oponente_id = ?) AND oponente_tipo = 'aluno'
            `, [alunoId, alunoId, alunoId, alunoId])
        ]);

        const career = careerMap.get(alunoId) || createEmptyCareer(alunoId);
        const att = attendanceMap.get(alunoId) || { checkins30d: 0 };
        const vitorias = Number(statsRows[0]?.[0]?.vitorias || 0);

        const titles = evaluateMasteryTitles(career);
        const cosmeticos = evaluateUnlockedCosmetics(career, {
            vitorias,
            checkins30d: att.checkins30d,
            isBeltHolder: beltState.campeao_aluno_id === alunoId
        });

        const saved = await arenaPersistenceService.saveCosmeticsLoadout(alunoId, req.body || {}, {
            shorts: cosmeticos.shorts,
            ringues: cosmeticos.ringues,
            titles
        });

        if (!saved.ok) {
            return res.status(saved.status || 403).json({ success: false, error: saved.error });
        }

        res.json({
            success: true,
            message: 'Personalização do lutador salva!',
            data: saved.data
        });
    } catch (err) {
        console.error('[ArenaAluno] Erro ao personalizar lutador:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao salvar personalização da Arena.' });
    }
});

// POST /api/aluno/arena/torre/iniciar - Inicia desafio arcade Torre do Tatame (5 andares)
alunoRouter.post('/torre/iniciar', authenticateToken, async (req, res) => {
    try {
        await Promise.all([
            arenaCombatService.ensureTables(),
            arenaPersistenceService.ensureTables()
        ]);
        const cfg = await arenaCombatService.getConfig();
        if (!cfg.arena_ativo) {
            return res.status(403).json({ success: false, error: 'A Arena 8-Bit está desativada pela administração.' });
        }

        const { alunoId, isStaff } = resolveArenaActor(req);
        if (!alunoId && !isStaff) {
            return res.status(401).json({ success: false, error: 'Atleta não autenticado.' });
        }

        const effectiveId = alunoId || 0;
        const isStaffPreview = Boolean(isStaff && !alunoId);
        let playerProfile;

        if (alunoId) {
            const [alunoRow, lutasHoje, hasRecentCheckin, rpgMap, attMap, misMap, careerMap] = await Promise.all([
                fetchAlunoWithBelt(alunoId),
                arenaCombatService.countTodayMatches(alunoId),
                Number(cfg.exigir_checkin_dias || 0) > 0
                    ? hasApprovedCheckinInLastDays(alunoId, cfg.exigir_checkin_dias)
                    : Promise.resolve(true),
                fetchLatestRpgByAlunoIds([alunoId]),
                fetchAttendanceStatsByAlunoIds([alunoId]),
                fetchCompletedMissionsByAlunoIds([alunoId]),
                arenaPersistenceService.getCareerMapByAlunoIds([alunoId])
            ]);
            if (!alunoRow) {
                return res.status(404).json({ success: false, error: 'Aluno não encontrado ou inativo.' });
            }
            const elig = evaluateChallengeEligibility({
                cfg,
                playerProfile: { avaliado_pelo_professor: rpgMap.has(alunoId) },
                oponenteTipo: 'torre',
                lutasHojeTotal: lutasHoje,
                hasRecentCheckin,
                isStaffPreview: false
            });
            if (!elig.allowed) {
                return res.status(elig.status || 403).json({ success: false, code: elig.code, error: elig.error });
            }
            const att = attMap.get(alunoId) || { emRitmoTreino: false, checkins30d: 0 };
            const pCareer = careerMap.get(alunoId) || createEmptyCareer(alunoId);
            playerProfile = {
                ...formatFighterResponse(alunoRow, rpgMap.get(alunoId) || null, {
                    emRitmoTreino: att.emRitmoTreino,
                    checkins30d: att.checkins30d,
                    missoesConcluidas: misMap.get(alunoId) || 0
                }),
                short_equipado: pCareer.short_equipado || 'padrao',
                ringue_equipado: pCareer.ringue_equipado || 'tatame',
                titulo_arena_label: getTitleLabelById(pCareer.titulo_arena_equipado),
                frase_vitoria: pCareer.frase_vitoria || null
            };
        } else {
            const staffStats = mapRpgToFighterStats({
                is_rpg: true,
                pilares: { inteligencia: 14, destreza: 14, agilidade: 13, forca: 14, vitalidade: 14 }
            }, { emRitmoTreino: true, graduacaoOrdem: 5 });
            playerProfile = {
                id: 0,
                nome_completo: req.user.nome || 'Mestre',
                primeiro_nome: 'Mestre',
                nome_curto: 'Mestre',
                prajied_nome: 'Instrutor',
                prajied_ordem: 5,
                prajied_cor: '#f59e0b',
                luva_cor: '#f59e0b',
                tom_pele: 'branca',
                cabelo: 'cabelo-homem-2.png',
                genero: 'M',
                show_mongkon: true,
                short_equipado: 'campeao_dourado',
                ringue_equipado: 'lumpinee',
                ...staffStats
            };
        }

        const colleagueRows = await fetchActiveColleagueRows(alunoId);
        const colIds = colleagueRows.map(c => Number(c.id));
        const [colRpg, colAtt, colMis, colCareers] = await Promise.all([
            fetchLatestRpgByAlunoIds(colIds),
            fetchAttendanceStatsByAlunoIds(colIds),
            fetchCompletedMissionsByAlunoIds(colIds),
            arenaPersistenceService.getCareerMapByAlunoIds(colIds)
        ]);

        const candidates = colleagueRows.map(row => {
            const cid = Number(row.id);
            const att = colAtt.get(cid) || { emRitmoTreino: false, checkins30d: 0 };
            const prof = formatFighterResponse(row, colRpg.get(cid) || null, {
                emRitmoTreino: att.emRitmoTreino,
                checkins30d: att.checkins30d,
                missoesConcluidas: colMis.get(cid) || 0
            });
            const cCareer = colCareers.get(cid) || createEmptyCareer(cid);
            return {
                ...prof,
                short_equipado: cCareer.short_equipado || 'padrao',
                titulo_arena_label: getTitleLabelById(cCareer.titulo_arena_equipado),
                _ai_profile: applyGhostDnaToAi(deriveAiProfile(prof), cCareer)
            };
        });

        const bossFinal = cfg.boss_ativo ? buildWeeklyBossProfile(cfg) : null;
        const andares = buildTowerLadder(candidates, playerProfile, bossFinal);
        const session = arenaPersistenceService.createTowerSession(effectiveId);

        res.json({
            success: true,
            data: {
                torre_token: session.torre_token,
                player: playerProfile,
                andares
            }
        });
    } catch (err) {
        console.error('[ArenaAluno] Erro ao iniciar Torre do Tatame:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao iniciar Torre do Tatame.' });
    }
});

// POST /api/aluno/arena/torre/finalizar - Valida token da Torre e grava recorde/maestria
alunoRouter.post('/torre/finalizar', authenticateToken, async (req, res) => {
    try {
        await arenaCombatService.ensureTables();
        const { alunoId, isStaff } = resolveArenaActor(req);
        if (!alunoId && !isStaff) {
            return res.status(401).json({ success: false, error: 'Atleta não autenticado.' });
        }

        const session = arenaPersistenceService.consumeTowerSession(req.body?.torre_token, alunoId || 0);
        if (!session) {
            return res.status(400).json({ success: false, error: 'Sessão da Torre inválida ou já encerrada.' });
        }

        const result = await arenaPersistenceService.recordTowerResult({
            alunoId: alunoId || 0,
            andarAlcancado: req.body?.andar_alcancado,
            duracaoSegundos: req.body?.duracao_segundos,
            telemetry: {
                parries: parseInt(req.body?.parries || 0, 10) || 0,
                checks: parseInt(req.body?.checks || 0, 10) || 0,
                combos: parseInt(req.body?.combos || 0, 10) || 0,
                counters: parseInt(req.body?.counters || 0, 10) || 0,
                dodges: parseInt(req.body?.dodges || 0, 10) || 0,
                perfect_rounds: parseInt(req.body?.perfect_rounds || 0, 10) || 0,
                criticos: parseInt(req.body?.criticos || 0, 10) || 0,
                especiais_usados: parseInt(req.body?.especiais_usados || 0, 10) || 0,
                dano_causado: parseInt(req.body?.dano_causado || 0, 10) || 0
            }
        });

        const rankingTorre = await arenaPersistenceService.getTowerLeaderboard(10);
        res.json({
            success: true,
            data: {
                ...result,
                ranking_torre: rankingTorre
            }
        });
    } catch (err) {
        console.error('[ArenaAluno] Erro ao finalizar Torre do Tatame:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao registrar resultado da Torre.' });
    }
});

module.exports = {
    adminRouter,
    alunoRouter
};
