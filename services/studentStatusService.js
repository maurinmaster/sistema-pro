const checkinSmartService = require('./checkinSmartService');

let schemaReadyPromise = null;
let lastSyncAtMs = 0;
let syncRunningPromise = null;

function toIsoDateOnly(val) {
    if (!val) return null;
    if (val instanceof Date && !Number.isNaN(val.getTime())) {
        return val.toISOString().slice(0, 10);
    }
    const str = String(val).trim();
    const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : null;
}

/**
 * Calcula a diferença inteira em dias corridos (endIso - startIso).
 */
function daysBetweenIso(startIso, endIso) {
    const s = toIsoDateOnly(startIso);
    const e = toIsoDateOnly(endIso);
    if (!s || !e) return null;

    const [sy, sm, sd] = s.split('-').map(Number);
    const [ey, em, ed] = e.split('-').map(Number);
    const startUtc = Date.UTC(sy, sm - 1, sd);
    const endUtc = Date.UTC(ey, em - 1, ed);
    return Math.floor((endUtc - startUtc) / (24 * 60 * 60 * 1000));
}

/**
 * Avalia regras automáticas de inativação de um aluno:
 * 1) Após 7 dias do cadastro sem plano ativo e sem check-in nos últimos 7 dias;
 * 2) Inadimplente há mais de 30 dias e sem check-in nos últimos 30 dias.
 * Respeita carência de 7 dias após reativação manual.
 */
function evaluateAutoInactivationRule(student = {}, hojeIso = null) {
    const status = String(student.status || '').toLowerCase();
    if (status !== 'ativo') {
        return { shouldInactivate: false, reason: null };
    }

    const refIso = toIsoDateOnly(hojeIso) || checkinSmartService.getBrazilNowParts().dateIso;

    const reativadoIso = toIsoDateOnly(student.reativado_em_iso || student.reativado_em);
    if (reativadoIso) {
        const diasDesdeReativacao = daysBetweenIso(reativadoIso, refIso);
        if (diasDesdeReativacao !== null && diasDesdeReativacao < 7) {
            return { shouldInactivate: false, reason: 'grace_after_reactivation' };
        }
    }

    const hasActivePlan = Boolean(Number(student.has_active_plan) > 0 || student.has_active_plan === true);
    const hasRecentCheckin7d = Boolean(Number(student.has_recent_checkin_7d) > 0 || student.has_recent_checkin_7d === true);
    const hasRecentCheckin30d = Boolean(Number(student.has_recent_checkin_30d) > 0 || student.has_recent_checkin_30d === true);

    // Regra 1: >= 7 dias após cadastro, sem plano cadastrado e sem check-in diário
    const createdIso = toIsoDateOnly(student.created_at_iso || student.created_at);
    if (!hasActivePlan && !hasRecentCheckin7d && createdIso) {
        const diasCadastro = daysBetweenIso(createdIso, refIso);
        if (diasCadastro !== null && diasCadastro >= 7) {
            return { shouldInactivate: true, reason: 'sem_plano_e_sem_checkin_7d' };
        }
    }

    // Regra 2: inadimplente > 30 dias e sem registro de check-in diário
    const oldestDueIso = toIsoDateOnly(student.oldest_overdue_due_date);
    if (oldestDueIso && !hasRecentCheckin30d) {
        const diasAtraso = daysBetweenIso(oldestDueIso, refIso);
        if (diasAtraso !== null && diasAtraso > 30) {
            return { shouldInactivate: true, reason: 'inadimplente_30d_e_sem_checkin' };
        }
    }

    return { shouldInactivate: false, reason: null };
}

async function ensureStudentStatusSchema(pool) {
    if (schemaReadyPromise) return schemaReadyPromise;

    schemaReadyPromise = (async () => {
        const [cols] = await pool.query(`
            SELECT COLUMN_NAME
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'alunos' AND COLUMN_NAME = 'reativado_em'
            LIMIT 1
        `);
        if (cols.length === 0) {
            await pool.query('ALTER TABLE `alunos` ADD COLUMN `reativado_em` DATETIME NULL DEFAULT NULL AFTER `status`');
        }
    })();

    try {
        await schemaReadyPromise;
    } catch (err) {
        schemaReadyPromise = null;
        throw err;
    }
}

async function syncAutoInactiveStudents(pool, options = {}) {
    const force = Boolean(options.force);
    const minIntervalMs = Number.isFinite(Number(options.minIntervalMs))
        ? Math.max(0, Number(options.minIntervalMs))
        : (10 * 60 * 1000);

    const nowMs = Date.now();
    if (!force && (nowMs - lastSyncAtMs) < minIntervalMs) {
        return { skipped: true, inactivatedCount: 0, ids: [] };
    }

    if (syncRunningPromise) {
        return syncRunningPromise;
    }

    syncRunningPromise = (async () => {
        await ensureStudentStatusSchema(pool);
        const hojeIso = checkinSmartService.getBrazilNowParts().dateIso;

        const [candidates] = await pool.query(`
            SELECT
                a.id,
                a.status,
                DATE_FORMAT(a.created_at, '%Y-%m-%d') AS created_at_iso,
                DATE_FORMAT(a.reativado_em, '%Y-%m-%d') AS reativado_em_iso,
                (
                    SELECT COUNT(*)
                    FROM matriculas mat
                    WHERE mat.aluno_id = a.id AND mat.status = 'ativa'
                ) AS has_active_plan,
                (
                    SELECT COUNT(*)
                    FROM checkins c7
                    WHERE c7.aluno_id = a.id
                      AND c7.status = 'aprovado'
                      AND DATE(c7.data_hora_checkin) >= DATE_SUB(?, INTERVAL 6 DAY)
                ) AS has_recent_checkin_7d,
                (
                    SELECT COUNT(*)
                    FROM checkins c30
                    WHERE c30.aluno_id = a.id
                      AND c30.status = 'aprovado'
                      AND DATE(c30.data_hora_checkin) >= DATE_SUB(?, INTERVAL 29 DAY)
                ) AS has_recent_checkin_30d,
                (
                    SELECT DATE_FORMAT(MIN(f.data_vencimento), '%Y-%m-%d')
                    FROM faturas f
                    WHERE f.aluno_id = a.id
                      AND (f.status = 'atrasado' OR (f.status = 'pendente' AND f.data_vencimento < ?))
                ) AS oldest_overdue_due_date
            FROM alunos a
            WHERE a.deleted_at IS NULL
              AND a.status = 'ativo'
        `, [hojeIso, hojeIso, hojeIso]);

        const toInactivateIds = [];
        const reasons = { sem_plano_e_sem_checkin_7d: 0, inadimplente_30d_e_sem_checkin: 0 };

        for (const student of candidates) {
            const evalRes = evaluateAutoInactivationRule(student, hojeIso);
            if (evalRes.shouldInactivate) {
                toInactivateIds.push(Number(student.id));
                if (evalRes.reason && reasons[evalRes.reason] !== undefined) {
                    reasons[evalRes.reason] += 1;
                }
            }
        }

        if (toInactivateIds.length > 0) {
            const placeholders = toInactivateIds.map(() => '?').join(', ');
            await pool.query(
                `UPDATE alunos SET status = 'inativo' WHERE id IN (${placeholders}) AND status = 'ativo' AND deleted_at IS NULL`,
                toInactivateIds
            );
            console.log(`[AutoInativacao] ${toInactivateIds.length} aluno(s) marcado(s) como inativo(s):`, reasons);
        }

        lastSyncAtMs = Date.now();
        return {
            skipped: false,
            inactivatedCount: toInactivateIds.length,
            ids: toInactivateIds,
            reasons
        };
    })();

    try {
        return await syncRunningPromise;
    } finally {
        syncRunningPromise = null;
    }
}

function startAutoInactivationScheduler(pool) {
    if (process.env.NODE_ENV === 'test') return;

    const initialTimer = setTimeout(() => {
        syncAutoInactiveStudents(pool, { force: true }).catch((err) => {
            console.warn('[AutoInativacao] Aviso na rotina inicial:', err.message);
        });
    }, 15000);
    if (typeof initialTimer.unref === 'function') initialTimer.unref();

    const intervalTimer = setInterval(() => {
        syncAutoInactiveStudents(pool, { force: true }).catch((err) => {
            console.warn('[AutoInativacao] Aviso na rotina periódica:', err.message);
        });
    }, 6 * 60 * 60 * 1000);
    if (typeof intervalTimer.unref === 'function') intervalTimer.unref();
}

module.exports = {
    daysBetweenIso,
    evaluateAutoInactivationRule,
    ensureStudentStatusSchema,
    syncAutoInactiveStudents,
    startAutoInactivationScheduler
};
