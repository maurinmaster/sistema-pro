const rpgEvaluationService = require('./rpgEvaluationService');

let schemaReadyPromise = null;

function buildServiceError(statusCode, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

function safeParseCriteriaList(raw) {
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }
    return [];
}

function normalizeFormularioRow(row = {}) {
    const criterios = safeParseCriteriaList(row.criterios_json);
    const contagemPilares = {
        inteligencia: 0,
        destreza: 0,
        agilidade: 0,
        forca: 0,
        vitalidade: 0
    };
    criterios.forEach((c) => {
        if (contagemPilares[c.pilar] !== undefined) {
            contagemPilares[c.pilar] += 1;
        }
    });

    return {
        id: Number(row.id),
        nome: row.nome,
        descricao: row.descricao || null,
        modalidade_id: row.modalidade_id ? Number(row.modalidade_id) : null,
        modalidade_nome: row.modalidade_nome || null,
        is_padrao: Boolean(Number(row.is_padrao)),
        ativo: row.ativo === undefined ? true : Boolean(Number(row.ativo)),
        total_criterios: criterios.length,
        contagem_pilares: contagemPilares,
        criterios,
        criado_por: row.criado_por ? Number(row.criado_por) : null,
        created_at: row.created_at || null,
        updated_at: row.updated_at || null
    };
}

async function ensureRpgColumn(pool, tableName, columnName, definition) {
    const [cols] = await pool.query(`
        SELECT COLUMN_NAME
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?
        LIMIT 1
    `, [tableName, columnName]);

    if (cols.length === 0) {
        await pool.query(`ALTER TABLE \`${tableName}\` ADD COLUMN \`${columnName}\` ${definition}`);
    }
}

async function ensureRpgFormulariosSchema(pool) {
    if (schemaReadyPromise) {
        return schemaReadyPromise;
    }

    schemaReadyPromise = (async () => {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS rpg_formularios (
                id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                nome VARCHAR(120) NOT NULL,
                descricao VARCHAR(500) NULL,
                modalidade_id BIGINT UNSIGNED NULL,
                criterios_json JSON NOT NULL,
                is_padrao TINYINT(1) NOT NULL DEFAULT 0,
                ativo TINYINT(1) NOT NULL DEFAULT 1,
                criado_por BIGINT UNSIGNED NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                INDEX idx_rpg_form_modalidade (modalidade_id, ativo),
                INDEX idx_rpg_form_ativo (ativo, is_padrao)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);

        await ensureRpgColumn(pool, 'aluno_avaliacoes_desempenho', 'formulario_id', 'BIGINT UNSIGNED NULL AFTER modelo_avaliacao');
        await ensureRpgColumn(pool, 'aluno_avaliacoes_desempenho', 'formulario_nome', 'VARCHAR(120) NULL AFTER formulario_id');

        const [countRows] = await pool.query('SELECT COUNT(*) AS total FROM rpg_formularios WHERE ativo = 1');
        const total = countRows.length > 0 ? Number(countRows[0].total || 0) : 0;
        if (total === 0) {
            const tpl = rpgEvaluationService.getDefaultRpgQuestionnaireTemplate();
            let muayId = null;
            try {
                const [mods] = await pool.query(
                    `SELECT id FROM modalidades WHERE ativo = 1 AND LOWER(nome) LIKE '%muay%' ORDER BY id ASC LIMIT 1`
                );
                if (mods.length > 0) muayId = Number(mods[0].id);
            } catch {
                muayId = null;
            }

            await pool.query(`
                INSERT INTO rpg_formularios (nome, descricao, modalidade_id, criterios_json, is_padrao, ativo)
                VALUES (?, ?, ?, ?, 1, 1)
            `, [
                tpl.nome,
                tpl.descricao,
                muayId,
                JSON.stringify(tpl.criterios)
            ]);
        }
    })();

    try {
        await schemaReadyPromise;
    } catch (err) {
        schemaReadyPromise = null;
        throw err;
    }
}

async function listFormularios(pool, options = {}) {
    await ensureRpgFormulariosSchema(pool);

    const conditions = [];
    const params = [];

    if (!options.includeInactive) {
        conditions.push('rf.ativo = 1');
    }
    if (options.modalidadeId !== undefined && options.modalidadeId !== null && String(options.modalidadeId).trim() !== '') {
        const modId = Number(options.modalidadeId);
        if (Number.isInteger(modId) && modId > 0) {
            conditions.push('(rf.modalidade_id = ? OR rf.modalidade_id IS NULL)');
            params.push(modId);
        }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const [rows] = await pool.query(`
        SELECT rf.*, m.nome AS modalidade_nome
        FROM rpg_formularios rf
        LEFT JOIN modalidades m ON m.id = rf.modalidade_id
        ${whereClause}
        ORDER BY rf.is_padrao DESC, rf.id ASC
    `, params);

    return rows.map(normalizeFormularioRow);
}

async function getFormularioById(pool, id) {
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) return null;
    await ensureRpgFormulariosSchema(pool);

    const [rows] = await pool.query(`
        SELECT rf.*, m.nome AS modalidade_nome
        FROM rpg_formularios rf
        LEFT JOIN modalidades m ON m.id = rf.modalidade_id
        WHERE rf.id = ? AND rf.ativo = 1
        LIMIT 1
    `, [numId]);

    if (rows.length === 0) return null;
    return normalizeFormularioRow(rows[0]);
}

async function validateModalidadeExists(pool, modalidadeId) {
    if (!modalidadeId) return;
    const [mods] = await pool.query('SELECT id FROM modalidades WHERE id = ? AND ativo = 1 LIMIT 1', [modalidadeId]);
    if (mods.length === 0) {
        throw buildServiceError(400, 'Modalidade informada não encontrada ou inativa.');
    }
}

async function clearPreviousDefault(pool, modalidadeId, excludeId = null) {
    if (modalidadeId) {
        if (excludeId) {
            await pool.query('UPDATE rpg_formularios SET is_padrao = 0 WHERE modalidade_id = ? AND id <> ?', [modalidadeId, excludeId]);
        } else {
            await pool.query('UPDATE rpg_formularios SET is_padrao = 0 WHERE modalidade_id = ?', [modalidadeId]);
        }
    } else {
        if (excludeId) {
            await pool.query('UPDATE rpg_formularios SET is_padrao = 0 WHERE modalidade_id IS NULL AND id <> ?', [excludeId]);
        } else {
            await pool.query('UPDATE rpg_formularios SET is_padrao = 0 WHERE modalidade_id IS NULL');
        }
    }
}

async function createFormulario(pool, payload, userId = null) {
    await ensureRpgFormulariosSchema(pool);
    const validated = rpgEvaluationService.validateRpgQuestionnairePayload(payload);
    if (validated.error) {
        throw buildServiceError(400, validated.error);
    }

    const { nome, descricao, modalidade_id: modalidadeId, is_padrao: isPadrao, criterios } = validated.data;
    await validateModalidadeExists(pool, modalidadeId);

    if (isPadrao) {
        await clearPreviousDefault(pool, modalidadeId, null);
    }

    const [res] = await pool.query(`
        INSERT INTO rpg_formularios (nome, descricao, modalidade_id, criterios_json, is_padrao, ativo, criado_por)
        VALUES (?, ?, ?, ?, ?, 1, ?)
    `, [
        nome,
        descricao,
        modalidadeId,
        JSON.stringify(criterios),
        isPadrao ? 1 : 0,
        userId ? Number(userId) : null
    ]);

    return getFormularioById(pool, res.insertId);
}

async function updateFormulario(pool, id, payload) {
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) {
        throw buildServiceError(400, 'ID de questionário inválido.');
    }

    const existing = await getFormularioById(pool, numId);
    if (!existing) {
        throw buildServiceError(404, 'Questionário RPG não encontrado.');
    }

    const validated = rpgEvaluationService.validateRpgQuestionnairePayload(payload);
    if (validated.error) {
        throw buildServiceError(400, validated.error);
    }

    const { nome, descricao, modalidade_id: modalidadeId, is_padrao: isPadrao, criterios } = validated.data;
    await validateModalidadeExists(pool, modalidadeId);

    if (isPadrao) {
        await clearPreviousDefault(pool, modalidadeId, numId);
    }

    await pool.query(`
        UPDATE rpg_formularios
        SET nome = ?, descricao = ?, modalidade_id = ?, criterios_json = ?, is_padrao = ?
        WHERE id = ? AND ativo = 1
    `, [
        nome,
        descricao,
        modalidadeId,
        JSON.stringify(criterios),
        isPadrao ? 1 : 0,
        numId
    ]);

    return getFormularioById(pool, numId);
}

async function deactivateFormulario(pool, id) {
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) {
        throw buildServiceError(400, 'ID de questionário inválido.');
    }

    const existing = await getFormularioById(pool, numId);
    if (!existing) {
        throw buildServiceError(404, 'Questionário RPG não encontrado.');
    }

    const [countRows] = await pool.query('SELECT COUNT(*) AS total FROM rpg_formularios WHERE ativo = 1');
    const total = countRows.length > 0 ? Number(countRows[0].total || 0) : 0;
    if (total <= 1) {
        throw buildServiceError(400, 'É necessário manter pelo menos um questionário RPG ativo no sistema.');
    }

    await pool.query('UPDATE rpg_formularios SET ativo = 0, is_padrao = 0 WHERE id = ?', [numId]);
    return { id: numId, desativado: true };
}

module.exports = {
    normalizeFormularioRow,
    ensureRpgFormulariosSchema,
    listFormularios,
    getFormularioById,
    createFormulario,
    updateFormulario,
    deactivateFormulario
};
