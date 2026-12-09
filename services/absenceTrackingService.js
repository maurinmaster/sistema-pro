const checkinSmartService = require('./checkinSmartService');
const { daysBetweenIso } = require('./studentStatusService');
const notificationConfigService = require('./notificationConfigService');

const DEFAULT_WEEKDAYS = ['SEG', 'TER', 'QUA', 'QUI', 'SEX'];
const ALLOWED_STATUS_FILTERS = new Set(['ativo', 'inativo', 'todos']);

let alertsTableChecked = false;

function addDaysIso(isoDate, deltaDays) {
    const clean = checkinSmartService.extractIsoDate(isoDate);
    if (!clean) return '';
    const [y, m, d] = clean.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + Number(deltaDays || 0)));
    return dt.toISOString().slice(0, 10);
}

/**
 * Resolve os dias da semana de treino aplicáveis à modalidade do aluno com base nas turmas ativas.
 * Caso a modalidade não possua turma específica, usa a união das turmas ativas; se não houver turmas, usa SEG..SEX.
 */
function extractTrainingWeekdaysForModality(turmas = [], modalidadeId = null) {
    const activeTurmas = Array.isArray(turmas) ? turmas : [];
    const targetModId = modalidadeId ? Number(modalidadeId) : null;

    const collectDays = (list) => {
        const set = new Set();
        for (const t of list) {
            const raw = String(t?.dias_semana || '')
                .split(',')
                .map(d => d.trim().toUpperCase())
                .filter(Boolean);
            for (const code of raw) {
                set.add(code);
            }
        }
        return set;
    };

    if (targetModId) {
        const modTurmas = activeTurmas.filter(t => Number(t?.modalidade_id || 0) === targetModId);
        const modSet = collectDays(modTurmas);
        if (modSet.size > 0) return modSet;
    }

    const allSet = collectDays(activeTurmas);
    if (allSet.size > 0) return allSet;

    return new Set(DEFAULT_WEEKDAYS);
}

/**
 * Calcula faltas consecutivas em dias previstos de treino e dias corridos sem treinar para um aluno.
 */
function computeStudentAbsenceMetrics(student = {}, options = {}) {
    const hojeIso = checkinSmartService.extractIsoDate(options.hojeIso) || checkinSmartService.getBrazilNowParts().dateIso;
    const turmas = Array.isArray(options.turmas) ? options.turmas : [];

    const ultimoCheckinIso = checkinSmartService.extractIsoDate(student.ultimo_checkin_data);
    const createdIso = checkinSmartService.extractIsoDate(student.data_cadastro || student.created_at_iso || student.created_at);
    const reativadoIso = checkinSmartService.extractIsoDate(student.reativado_em_iso || student.reativado_em);

    let diasSemTreinar = 0;
    let faltasConsecutivas = 0;

    if (ultimoCheckinIso && ultimoCheckinIso >= hojeIso) {
        diasSemTreinar = 0;
        faltasConsecutivas = 0;
    } else {
        let refDate = ultimoCheckinIso;
        let startCursor = ultimoCheckinIso ? addDaysIso(ultimoCheckinIso, 1) : '';

        if (!refDate) {
            refDate = (reativadoIso && (!createdIso || reativadoIso > createdIso))
                ? reativadoIso
                : (createdIso || hojeIso);
            startCursor = refDate;
        }

        const rawDiff = daysBetweenIso(refDate, hojeIso);
        diasSemTreinar = rawDiff !== null ? Math.max(0, rawDiff) : 0;

        const endCursor = addDaysIso(hojeIso, -1);
        if (startCursor && endCursor && startCursor <= endCursor) {
            const trainingDays = extractTrainingWeekdaysForModality(turmas, student.modalidade_id);
            let cursor = startCursor;
            let guard = 0;
            while (cursor && cursor <= endCursor && guard < 1095) {
                const weekday = checkinSmartService.getWeekdayCodeFromIso(cursor);
                if (weekday && trainingDays.has(weekday)) {
                    faltasConsecutivas++;
                }
                cursor = addDaysIso(cursor, 1);
                guard++;
            }
        }
    }

    let nivelRisco = 'ok';
    if (faltasConsecutivas >= 10 || diasSemTreinar >= 15) {
        nivelRisco = 'critico';
    } else if (faltasConsecutivas >= 5 || diasSemTreinar >= 7) {
        nivelRisco = 'alerta';
    } else if (faltasConsecutivas >= 3 || diasSemTreinar >= 4) {
        nivelRisco = 'atencao';
    }

    return {
        id: Number(student.id),
        nome_completo: student.nome_completo || 'Aluno',
        status: student.status || 'ativo',
        foto_perfil_url: student.foto_perfil_url || null,
        modalidade_id: student.modalidade_id ? Number(student.modalidade_id) : null,
        modalidade_nome: student.modalidade_nome || 'Geral',
        telefone_whatsapp: student.telefone_whatsapp || '',
        email: student.email || '',
        receber_whatsapp: student.receber_whatsapp === 0 ? 0 : 1,
        total_checkins: Number(student.total_checkins || 0),
        ultimo_checkin_data: ultimoCheckinIso || null,
        data_cadastro: createdIso || null,
        dias_sem_treinar: diasSemTreinar,
        faltas_consecutivas: faltasConsecutivas,
        nivel_risco: nivelRisco
    };
}

/**
 * Monta e ordena o ranking de faltas em sequência (sempre os alunos com mais faltas no topo).
 */
function buildAbsenceRanking(students = [], turmas = [], options = {}) {
    const hojeIso = checkinSmartService.extractIsoDate(options.hojeIso) || checkinSmartService.getBrazilNowParts().dateIso;
    const minFaltas = Number.isFinite(Number(options.minFaltas)) ? Math.max(0, parseInt(String(options.minFaltas), 10)) : 0;
    const busca = typeof options.busca === 'string' ? options.busca.trim().toLowerCase() : '';

    return (Array.isArray(students) ? students : [])
        .map(s => computeStudentAbsenceMetrics(s, { hojeIso, turmas }))
        .filter(item => item.faltas_consecutivas >= minFaltas)
        .filter(item => {
            if (!busca) return true;
            const hay = `${item.nome_completo} ${item.modalidade_nome} ${item.telefone_whatsapp} ${item.email}`.toLowerCase();
            return hay.includes(busca);
        })
        .sort((a, b) => {
            if (b.faltas_consecutivas !== a.faltas_consecutivas) {
                return b.faltas_consecutivas - a.faltas_consecutivas;
            }
            if (b.dias_sem_treinar !== a.dias_sem_treinar) {
                return b.dias_sem_treinar - a.dias_sem_treinar;
            }
            return String(a.nome_completo || '').localeCompare(String(b.nome_completo || ''), 'pt-BR');
        });
}

async function ensureAbsenceAlertsTable(pool) {
    if (alertsTableChecked) return;
    await pool.query(`
        CREATE TABLE IF NOT EXISTS alertas_faltas_enviados (
            id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
            aluno_id INT NOT NULL,
            ultimo_checkin_ref VARCHAR(20) NOT NULL DEFAULT 'sem_checkin',
            dias_sem_treinar INT NOT NULL DEFAULT 0,
            faltas_consecutivas INT NOT NULL DEFAULT 0,
            enviado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_aluno_enviado (aluno_id, enviado_em)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    alertsTableChecked = true;
}

async function fetchStudentsForAbsenceReport(pool, { status = 'ativo' } = {}) {
    const cleanStatus = ALLOWED_STATUS_FILTERS.has(String(status || '').toLowerCase())
        ? String(status).toLowerCase()
        : 'ativo';

    let statusCondition = "a.status = 'ativo'";
    if (cleanStatus === 'inativo') {
        statusCondition = "a.status = 'inativo'";
    } else if (cleanStatus === 'todos') {
        statusCondition = '1=1';
    }

    const [students] = await pool.query(`
        SELECT
            a.id,
            a.nome_completo,
            a.status,
            a.foto_perfil_url,
            a.telefone_whatsapp,
            a.email,
            COALESCE(a.receber_whatsapp, 1) AS receber_whatsapp,
            DATE_FORMAT(a.created_at, '%Y-%m-%d') AS data_cadastro,
            DATE_FORMAT(a.reativado_em, '%Y-%m-%d') AS reativado_em,
            (
                SELECT ag.modalidade_id
                FROM aluno_graduacoes ag
                WHERE ag.aluno_id = a.id AND ag.atual = 1
                ORDER BY ag.id DESC
                LIMIT 1
            ) AS modalidade_id,
            (
                SELECT m.nome
                FROM aluno_graduacoes ag
                JOIN modalidades m ON m.id = ag.modalidade_id
                WHERE ag.aluno_id = a.id AND ag.atual = 1
                ORDER BY ag.id DESC
                LIMIT 1
            ) AS modalidade_nome,
            (
                SELECT DATE_FORMAT(MAX(DATE(c.data_hora_checkin)), '%Y-%m-%d')
                FROM checkins c
                WHERE c.aluno_id = a.id AND c.status = 'aprovado'
            ) AS ultimo_checkin_data,
            (
                SELECT COUNT(*)
                FROM checkins c
                WHERE c.aluno_id = a.id AND c.status = 'aprovado'
            ) AS total_checkins
        FROM alunos a
        WHERE a.deleted_at IS NULL
          AND ${statusCondition}
        ORDER BY a.nome_completo ASC
    `);

    const [turmas] = await pool.query(`
        SELECT id, modalidade_id, dias_semana
        FROM turmas
        WHERE ativo = 1
    `);

    return { students, turmas, status: cleanStatus };
}

/**
 * Executa a verificação e disparo automático de alertas de falta após X dias sem treinar.
 */
async function runAutomaticAbsenceAlerts(pool, options = {}) {
    const config = await notificationConfigService.getConfig();
    const rule = config?.regras?.alerta_faltas_consecutivas;

    if (!rule || !rule.ativo) {
        return { skipped: true, reason: 'disabled', checked: 0, eligible: 0, notified: 0, ids: [] };
    }

    if (!rule.aluno_whatsapp && !rule.aluno_email && !rule.admin_whatsapp && !rule.admin_email) {
        return { skipped: true, reason: 'no_channels', checked: 0, eligible: 0, notified: 0, ids: [] };
    }

    const diasThreshold = Math.min(90, Math.max(1, parseInt(String(rule.dias_sem_treino || 7), 10) || 7));
    const cooldownDays = Math.min(60, Math.max(1, parseInt(String(rule.intervalo_reenvio_dias || 7), 10) || 7));
    const maxBatch = Math.min(50, Math.max(1, parseInt(String(options.maxBatch || 20), 10) || 20));
    const hojeIso = checkinSmartService.getBrazilNowParts().dateIso;

    await ensureAbsenceAlertsTable(pool);
    const { students, turmas } = await fetchStudentsForAbsenceReport(pool, { status: 'ativo' });
    const ranking = buildAbsenceRanking(students, turmas, { hojeIso, minFaltas: 1 });
    const eligible = ranking.filter(item => item.dias_sem_treinar >= diasThreshold);

    if (eligible.length === 0) {
        return { skipped: false, checked: ranking.length, eligible: 0, notified: 0, ids: [], dias_sem_treino: diasThreshold };
    }

    const [recentRows] = await pool.query(
        'SELECT DISTINCT aluno_id FROM alertas_faltas_enviados WHERE enviado_em >= DATE_SUB(NOW(), INTERVAL ? DAY)',
        [cooldownDays]
    );
    const recentSet = new Set(recentRows.map(r => Number(r.aluno_id)));

    const toNotify = eligible.filter(item => !recentSet.has(item.id)).slice(0, maxBatch);
    const sentIds = [];

    for (const student of toNotify) {
        await pool.query(
            `INSERT INTO alertas_faltas_enviados (aluno_id, ultimo_checkin_ref, dias_sem_treinar, faltas_consecutivas)
             VALUES (?, ?, ?, ?)`,
            [
                student.id,
                student.ultimo_checkin_data || 'sem_checkin',
                student.dias_sem_treinar,
                student.faltas_consecutivas
            ]
        );

        await notificationConfigService.dispatchEvent('alerta_faltas_consecutivas', {
            alunoId: student.id,
            dedupeKey: `alerta_faltas:${student.id}:${hojeIso}`,
            variables: {
                faltas: String(student.faltas_consecutivas),
                dias_sem_treinar: String(student.dias_sem_treinar),
                ultimo_checkin: student.ultimo_checkin_data || 'Sem registro'
            },
            detalhes: [
                { label: 'Faltas em Sequência', value: `${student.faltas_consecutivas} aula(s)` },
                { label: 'Dias sem Treinar', value: `${student.dias_sem_treinar} dia(s)` },
                { label: 'Último Check-in', value: student.ultimo_checkin_data || 'Nunca treinou' }
            ]
        });

        sentIds.push(student.id);
    }

    return {
        skipped: false,
        checked: ranking.length,
        eligible: eligible.length,
        notified: sentIds.length,
        ids: sentIds,
        dias_sem_treino: diasThreshold
    };
}

function startAbsenceAlertScheduler(pool) {
    if (process.env.NODE_ENV === 'test') return;

    const initialTimer = setTimeout(() => {
        runAutomaticAbsenceAlerts(pool).catch((err) => {
            console.warn('[AlertaFaltas] Aviso na rotina inicial:', err.message);
        });
    }, 45000);
    if (typeof initialTimer.unref === 'function') initialTimer.unref();

    const intervalTimer = setInterval(() => {
        runAutomaticAbsenceAlerts(pool).catch((err) => {
            console.warn('[AlertaFaltas] Aviso na rotina periódica:', err.message);
        });
    }, 6 * 60 * 60 * 1000);
    if (typeof intervalTimer.unref === 'function') intervalTimer.unref();
}

module.exports = {
    DEFAULT_WEEKDAYS,
    addDaysIso,
    extractTrainingWeekdaysForModality,
    computeStudentAbsenceMetrics,
    buildAbsenceRanking,
    ensureAbsenceAlertsTable,
    fetchStudentsForAbsenceReport,
    runAutomaticAbsenceAlerts,
    startAbsenceAlertScheduler
};
