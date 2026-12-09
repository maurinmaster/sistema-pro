const express = require('express');
const router = express.Router();
const pool = require('../db/connection');
const { authenticateToken, authorizeRoles } = require('../middlewares/auth');
const { evaluateCheckinEligibility } = require('../services/domainRules');
const checkinSmartService = require('../services/checkinSmartService');
const absenceTrackingService = require('../services/absenceTrackingService');
const notificationConfigService = require('../services/notificationConfigService');
const whatsappService = require('../services/whatsappService');
const emailService = require('../services/emailService');

const ALLOWED_METHODS = new Set(['app_aluno', 'manual_professor', 'reconhecimento_facial']);
let checkinsAvulsoColEnsured = false;

async function ensureCheckinsAvulsoColumn() {
    if (checkinsAvulsoColEnsured) return;
    try {
        const dbName = process.env.DB_NAME || 'sistema_pro';
        const [rows] = await pool.query(
            `SELECT COUNT(*) AS count FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'checkins' AND COLUMN_NAME = 'registro_avulso'`,
            [dbName]
        );
        if (rows[0].count === 0) {
            await pool.query(
                'ALTER TABLE `checkins` ADD COLUMN `registro_avulso` TINYINT(1) NOT NULL DEFAULT 0 AFTER `turma_id`'
            );
        }
        checkinsAvulsoColEnsured = true;
    } catch (err) {
        console.warn('[Checkins] Aviso ao verificar coluna registro_avulso:', err.message);
    }
}

async function resolveDefaultModalidadeForAluno(alunoId) {
    const [gradRows] = await pool.query(`
        SELECT modalidade_id
        FROM aluno_graduacoes
        WHERE aluno_id = ? AND atual = 1
        ORDER BY id DESC
        LIMIT 1
    `, [alunoId]);
    if (gradRows.length > 0 && gradRows[0].modalidade_id) {
        return Number(gradRows[0].modalidade_id);
    }

    const [matRows] = await pool.query(`
        SELECT pm.modalidade_id
        FROM matriculas mat
        JOIN planos_modalidades pm ON pm.plano_id = mat.plano_id
        WHERE mat.aluno_id = ? AND mat.status = 'ativa'
        ORDER BY mat.id DESC, pm.modalidade_id ASC
        LIMIT 1
    `, [alunoId]);
    if (matRows.length > 0 && matRows[0].modalidade_id) {
        return Number(matRows[0].modalidade_id);
    }

    const [modRows] = await pool.query(`
        SELECT id
        FROM modalidades
        WHERE ativo = 1
        ORDER BY id ASC
        LIMIT 1
    `);
    if (modRows.length > 0 && modRows[0].id) {
        return Number(modRows[0].id);
    }

    return null;
}

// GET /api/checkins/painel-inteligente - Painel visual de presenças com ordenação por 1º check-in e horário habitual
router.get('/painel-inteligente', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    try {
        await ensureCheckinsAvulsoColumn();
        const nowBr = checkinSmartService.getBrazilNowParts();
        const hoje = nowBr.dateIso;
        const horaAtual = nowBr.hora;
        const minutoAtual = nowBr.minuto;
        const currentMinutes = nowBr.minutesOfDay;

        const rawData = typeof req.query.data === 'string' ? req.query.data.trim() : '';
        const dataReferencia = /^\d{4}-\d{2}-\d{2}$/.test(rawData) ? rawData : hoje;

        const rawHora = req.query.hora;
        let selectedHour = null;
        if (rawHora !== undefined && rawHora !== null && String(rawHora).trim() !== '' && rawHora !== 'auto') {
            const parsedHora = parseInt(String(rawHora), 10);
            if (!Number.isNaN(parsedHora) && parsedHora >= 0 && parsedHora <= 23) {
                selectedHour = parsedHora;
            }
        }

        // 1. Alunos ativos elegíveis para chamada rápida no painel
        const [alunosAtivos] = await pool.query(`
            SELECT
                a.id,
                a.nome_completo,
                a.foto_perfil_url,
                a.status,
                DATE_FORMAT(a.created_at, '%Y-%m-%d') AS data_cadastro,
                (
                    SELECT ag.modalidade_id
                    FROM aluno_graduacoes ag
                    WHERE ag.aluno_id = a.id AND ag.atual = 1
                    ORDER BY ag.id DESC
                    LIMIT 1
                ) AS grad_modalidade_id,
                (
                    SELECT m.nome
                    FROM aluno_graduacoes ag
                    JOIN modalidades m ON m.id = ag.modalidade_id
                    WHERE ag.aluno_id = a.id AND ag.atual = 1
                    ORDER BY ag.id DESC
                    LIMIT 1
                ) AS modalidade_nome,
                (
                    SELECT COUNT(*)
                    FROM faturas f
                    WHERE f.aluno_id = a.id
                      AND (f.status = 'atrasado' OR (f.status = 'pendente' AND f.data_vencimento < ?))
                ) AS faturas_atrasadas
            FROM alunos a
            WHERE a.deleted_at IS NULL
              AND a.status = 'ativo'
            ORDER BY a.nome_completo ASC
        `, [hoje]);

        // 2. Check-ins já registrados na data selecionada
        const [registradosRows] = await pool.query(`
            SELECT
                c.id AS checkin_id,
                c.aluno_id,
                c.modalidade_id,
                c.turma_id,
                COALESCE(c.registro_avulso, 0) AS registro_avulso,
                c.data_hora_checkin,
                DATE_FORMAT(c.data_hora_checkin, '%Y-%m-%d') AS data_local,
                DATE_FORMAT(c.data_hora_checkin, '%H:%i') AS hora_checkin,
                c.metodo,
                c.status,
                c.motivo_bloqueio,
                a.nome_completo,
                a.foto_perfil_url,
                m.nome AS modalidade_nome,
                t.nome AS turma_nome
            FROM checkins c
            JOIN alunos a ON a.id = c.aluno_id
            JOIN modalidades m ON m.id = c.modalidade_id
            LEFT JOIN turmas t ON t.id = c.turma_id
            WHERE a.deleted_at IS NULL
              AND DATE(c.data_hora_checkin) = ?
            ORDER BY c.data_hora_checkin DESC, c.id DESC
        `, [dataReferencia]);

        // 3. Total histórico por aluno (para identificar quem está fazendo o 1º check-in)
        const [totaisRows] = await pool.query(`
            SELECT aluno_id, COUNT(*) AS total_checkins
            FROM checkins
            GROUP BY aluno_id
        `);

        // 4. Minutos históricos dos últimos 120 dias ordenados do mais recente para o mais antigo
        const [horariosHistoricoRows] = await pool.query(`
            SELECT
                aluno_id,
                DATE_FORMAT(data_hora_checkin, '%Y-%m-%d') AS data_local,
                DATE_FORMAT(data_hora_checkin, '%H:%i') AS hora_local,
                HOUR(data_hora_checkin) AS hora,
                MINUTE(data_hora_checkin) AS minuto
            FROM checkins
            WHERE status = 'aprovado'
              AND data_hora_checkin >= DATE_SUB(?, INTERVAL 120 DAY)
            ORDER BY data_hora_checkin DESC, id DESC
        `, [hoje]);

        const historyStatsMap = new Map();
        for (const row of totaisRows) {
            const aid = Number(row.aluno_id);
            historyStatsMap.set(aid, {
                total_checkins: Number(row.total_checkins || 0),
                minutos_historico: [],
                ultimo_checkin_data: null,
                ultimo_checkin_hora: null
            });
        }
        for (const row of horariosHistoricoRows) {
            const aid = Number(row.aluno_id);
            if (!historyStatsMap.has(aid)) {
                historyStatsMap.set(aid, {
                    total_checkins: 1,
                    minutos_historico: [],
                    ultimo_checkin_data: null,
                    ultimo_checkin_hora: null
                });
            }
            const entry = historyStatsMap.get(aid);
            const mins = (Number(row.hora || 0) * 60) + Number(row.minuto || 0);
            entry.minutos_historico.push(mins);
            if (!entry.ultimo_checkin_data && row.data_local) {
                entry.ultimo_checkin_data = row.data_local;
                entry.ultimo_checkin_hora = row.hora_local || null;
            }
        }

        // Consolida nomes curtos consistentes considerando todos os alunos envolvidos
        const combinedForNames = new Map();
        alunosAtivos.forEach(a => combinedForNames.set(Number(a.id), { id: Number(a.id), nome_completo: a.nome_completo }));
        registradosRows.forEach(r => combinedForNames.set(Number(r.aluno_id), { id: Number(r.aluno_id), nome_completo: r.nome_completo }));
        const shortNamesMap = checkinSmartService.getDisplayShortNames(Array.from(combinedForNames.values()));

        const checkedInIds = new Set(registradosRows.map(r => Number(r.aluno_id)));
        const pendingCandidates = alunosAtivos
            .filter(a => !checkedInIds.has(Number(a.id)))
            .map(a => ({
                ...a,
                modalidade_id: a.grad_modalidade_id || null,
                faturas_atrasadas: Number(a.faturas_atrasadas || 0)
            }));

        const rankedPending = checkinSmartService.rankStudentsForSmartCheckin(
            pendingCandidates,
            historyStatsMap,
            { currentMinutes, windowMinutes: 90, selectedHour }
        ).map(item => ({
            ...item,
            nome_curto: shortNamesMap.get(Number(item.id)) || item.nome_curto
        }));

        const [turmasAtivas] = await pool.query(`
            SELECT id, modalidade_id, nome, dias_semana,
                   TIME_FORMAT(horario_inicio, '%H:%i') AS horario_inicio,
                   TIME_FORMAT(horario_fim, '%H:%i') AS horario_fim
            FROM turmas
            WHERE ativo = 1
            ORDER BY horario_inicio ASC, id ASC
        `);
        const gradeAtiva = checkinSmartService.findActiveScheduledTurma(turmasAtivas, {
            dateIso: nowBr.dateIso,
            minutesOfDay: nowBr.minutesOfDay
        });

        const registrados = registradosRows.map(r => ({
            checkin_id: Number(r.checkin_id),
            id: Number(r.aluno_id),
            aluno_id: Number(r.aluno_id),
            nome_completo: r.nome_completo,
            nome_curto: shortNamesMap.get(Number(r.aluno_id)) || String(r.nome_completo || '').split(/\s+/)[0],
            foto_perfil_url: r.foto_perfil_url,
            modalidade_id: Number(r.modalidade_id),
            modalidade_nome: r.modalidade_nome,
            turma_id: r.turma_id ? Number(r.turma_id) : null,
            turma_nome: r.turma_nome || null,
            registro_avulso: Boolean(r.registro_avulso),
            data_hora_checkin: r.data_hora_checkin,
            data_local: r.data_local,
            hora_checkin: r.hora_checkin,
            metodo: r.metodo,
            status: r.status,
            motivo_bloqueio: r.motivo_bloqueio || null
        }));

        const horariosDetectados = checkinSmartService.extractDetectedHours(horariosHistoricoRows);

        res.json({
            success: true,
            data: {
                hoje,
                data_referencia: dataReferencia,
                hora_atual: horaAtual,
                minuto_atual: minutoAtual,
                horario_atual_label: `${String(horaAtual).padStart(2, '0')}:${String(minutoAtual).padStart(2, '0')}`,
                grade_ativa: {
                    possui_turmas_cadastradas: gradeAtiva.hasScheduledTurmas,
                    dentro_da_grade: gradeAtiva.inSchedule,
                    turma_atual: gradeAtiva.activeTurma,
                    turmas_no_horario: gradeAtiva.matchingTurmas
                },
                horarios_detectados: horariosDetectados,
                pendentes: rankedPending,
                registrados,
                totais: {
                    pendentes: rankedPending.length,
                    registrados: registrados.length,
                    primeiro_checkin: rankedPending.filter(p => p.is_primeiro_checkin).length
                }
            }
        });
    } catch (err) {
        console.error('Erro ao carregar painel inteligente de check-ins:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao carregar painel inteligente de presenças.' });
    }
});

// GET /api/checkins/exportar - Extração de dados de presenças (CSV Excel ou JSON para impressão/PDF)
router.get('/exportar', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    try {
        const nowBr = checkinSmartService.getBrazilNowParts();
        const defaultEnd = nowBr.dateIso;
        const startDt = new Date(Date.parse(`${defaultEnd}T12:00:00Z`) - (29 * 24 * 60 * 60 * 1000));
        const defaultStart = startDt.toISOString().slice(0, 10);

        const rawStart = typeof req.query.data_inicio === 'string' ? req.query.data_inicio.trim() : '';
        const rawEnd = typeof req.query.data_fim === 'string' ? req.query.data_fim.trim() : '';
        const dataInicio = /^\d{4}-\d{2}-\d{2}$/.test(rawStart) ? rawStart : defaultStart;
        const dataFim = /^\d{4}-\d{2}-\d{2}$/.test(rawEnd) ? rawEnd : defaultEnd;

        if (dataFim < dataInicio) {
            return res.status(400).json({ success: false, error: 'A data final deve ser maior ou igual à data inicial.' });
        }
        const diffDays = Math.round((Date.parse(`${dataFim}T12:00:00Z`) - Date.parse(`${dataInicio}T12:00:00Z`)) / (24 * 60 * 60 * 1000));
        if (diffDays > 366) {
            return res.status(400).json({ success: false, error: 'O período máximo de extração é de 366 dias.' });
        }

        const rawModId = req.query.modalidade_id;
        const modalidadeId = (rawModId && String(rawModId).trim() !== '' && rawModId !== 'todas')
            ? parseInt(String(rawModId), 10)
            : null;
        const rawTurmaId = req.query.turma_id;
        const turmaId = (rawTurmaId && String(rawTurmaId).trim() !== '' && rawTurmaId !== 'todas')
            ? parseInt(String(rawTurmaId), 10)
            : null;

        const statusRaw = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : 'todos';
        const statusFilter = ['aprovado', 'bloqueado'].includes(statusRaw) ? statusRaw : 'todos';
        const tipo = req.query.tipo === 'resumo_alunos' ? 'resumo_alunos' : 'detalhado';
        const formato = req.query.formato === 'csv' ? 'csv' : 'json';

        if (tipo === 'resumo_alunos') {
            let sqlResumo = `
                SELECT
                    a.id AS aluno_id,
                    a.nome_completo AS aluno_nome,
                    a.status AS status_cadastro,
                    COALESCE(MAX(m.nome), 'Geral') AS modalidade_nome,
                    SUM(CASE WHEN c.id IS NOT NULL AND DATE(c.data_hora_checkin) BETWEEN ? AND ? ${statusFilter !== 'todos' ? 'AND c.status = ?' : "AND c.status = 'aprovado'"} THEN 1 ELSE 0 END) AS total_presencas,
                    DATE_FORMAT(MAX(CASE WHEN c.id IS NOT NULL AND DATE(c.data_hora_checkin) BETWEEN ? AND ? THEN c.data_hora_checkin ELSE NULL END), '%Y-%m-%d') AS ultimo_checkin_data,
                    DATE_FORMAT(MAX(CASE WHEN c.id IS NOT NULL AND DATE(c.data_hora_checkin) BETWEEN ? AND ? THEN c.data_hora_checkin ELSE NULL END), '%H:%i') AS ultimo_checkin_hora,
                    DATEDIFF(?, MAX(DATE(c.data_hora_checkin))) AS dias_sem_treinar,
                    ROUND(AVG(CASE WHEN c.id IS NOT NULL AND DATE(c.data_hora_checkin) BETWEEN ? AND ? AND c.status = 'aprovado' THEN HOUR(c.data_hora_checkin) ELSE NULL END)) AS horario_habitual_hora
                FROM alunos a
                LEFT JOIN aluno_graduacoes ag ON ag.id = (
                    SELECT ag2.id FROM aluno_graduacoes ag2
                    WHERE ag2.aluno_id = a.id AND ag2.atual = 1
                    ORDER BY ag2.id DESC LIMIT 1
                )
                LEFT JOIN modalidades m ON m.id = ag.modalidade_id
                LEFT JOIN checkins c ON c.aluno_id = a.id
                    ${modalidadeId && !Number.isNaN(modalidadeId) ? 'AND c.modalidade_id = ?' : ''}
                    ${turmaId && !Number.isNaN(turmaId) ? 'AND c.turma_id = ?' : ''}
                WHERE a.deleted_at IS NULL
            `;
            const paramsResumo = [dataInicio, dataFim];
            if (statusFilter !== 'todos') paramsResumo.push(statusFilter);
            paramsResumo.push(dataInicio, dataFim, dataInicio, dataFim, nowBr.dateIso, dataInicio, dataFim);
            if (modalidadeId && !Number.isNaN(modalidadeId)) paramsResumo.push(modalidadeId);
            if (turmaId && !Number.isNaN(turmaId)) paramsResumo.push(turmaId);
            if (modalidadeId && !Number.isNaN(modalidadeId)) {
                sqlResumo += ' AND (ag.modalidade_id = ? OR c.modalidade_id = ?)';
                paramsResumo.push(modalidadeId, modalidadeId);
            }
            sqlResumo += ' GROUP BY a.id, a.nome_completo, a.status ORDER BY total_presencas DESC, a.nome_completo ASC';

            const [rows] = await pool.query(sqlResumo, paramsResumo);

            if (formato === 'csv') {
                const csv = checkinSmartService.buildCheckinsCsv(rows, 'resumo_alunos');
                res.setHeader('Content-Type', 'text/csv; charset=utf-8');
                res.setHeader('Content-Disposition', `attachment; filename="presencas-resumo-alunos-${dataInicio}-a-${dataFim}.csv"`);
                return res.send(csv);
            }

            const totalPresencasPeriodo = rows.reduce((acc, r) => acc + Number(r.total_presencas || 0), 0);
            const alunosComPresenca = rows.filter(r => Number(r.total_presencas || 0) > 0).length;

            return res.json({
                success: true,
                data: {
                    periodo: { data_inicio: dataInicio, data_fim: dataFim },
                    tipo,
                    resumo: {
                        total_registros: totalPresencasPeriodo,
                        alunos_unicos: alunosComPresenca,
                        total_alunos_base: rows.length,
                        horario_pico: null
                    },
                    registros: rows
                }
            });
        }

        // Modo detalhado (cada check-in do período)
        let sqlDet = `
            SELECT
                c.id,
                c.aluno_id,
                DATE_FORMAT(c.data_hora_checkin, '%Y-%m-%d') AS data_local,
                DATE_FORMAT(c.data_hora_checkin, '%H:%i') AS hora_checkin,
                HOUR(c.data_hora_checkin) AS hora_cheia,
                c.status,
                c.motivo_bloqueio,
                c.metodo,
                a.nome_completo AS aluno_nome,
                a.cpf,
                m.nome AS modalidade_nome,
                t.nome AS turma_nome
            FROM checkins c
            JOIN alunos a ON a.id = c.aluno_id
            JOIN modalidades m ON m.id = c.modalidade_id
            LEFT JOIN turmas t ON t.id = c.turma_id
            WHERE a.deleted_at IS NULL
              AND DATE(c.data_hora_checkin) BETWEEN ? AND ?
        `;
        const paramsDet = [dataInicio, dataFim];
        if (modalidadeId && !Number.isNaN(modalidadeId) && modalidadeId > 0) {
            sqlDet += ' AND c.modalidade_id = ?';
            paramsDet.push(modalidadeId);
        }
        if (turmaId && !Number.isNaN(turmaId) && turmaId > 0) {
            sqlDet += ' AND c.turma_id = ?';
            paramsDet.push(turmaId);
        }
        if (statusFilter !== 'todos') {
            sqlDet += ' AND c.status = ?';
            paramsDet.push(statusFilter);
        }
        sqlDet += ' ORDER BY c.data_hora_checkin DESC, c.id DESC';

        const [rows] = await pool.query(sqlDet, paramsDet);

        if (formato === 'csv') {
            const csv = checkinSmartService.buildCheckinsCsv(rows, 'detalhado');
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="presencas-detalhado-${dataInicio}-a-${dataFim}.csv"`);
            return res.send(csv);
        }

        const uniqueAlunos = new Set(rows.map(r => Number(r.aluno_id)));
        const hourMap = new Map();
        rows.forEach((r) => {
            const h = Number(r.hora_cheia);
            if (Number.isInteger(h)) hourMap.set(h, (hourMap.get(h) || 0) + 1);
        });
        let picoHora = null;
        let picoTotal = 0;
        for (const [h, cnt] of hourMap.entries()) {
            if (cnt > picoTotal) {
                picoTotal = cnt;
                picoHora = `${String(h).padStart(2, '0')}h`;
            }
        }

        res.json({
            success: true,
            data: {
                periodo: { data_inicio: dataInicio, data_fim: dataFim },
                tipo,
                resumo: {
                    total_registros: rows.length,
                    alunos_unicos: uniqueAlunos.size,
                    horario_pico: picoHora
                },
                registros: rows
            }
        });
    } catch (err) {
        console.error('Erro ao exportar presenças:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao exportar registros de presenças.' });
    }
});

// GET /api/checkins/recentes - Lista os check-ins mais recentes (equipe)
router.get('/recentes', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT 
                c.id,
                c.data_hora_checkin,
                DATE_FORMAT(c.data_hora_checkin, '%Y-%m-%d') AS data_local,
                DATE_FORMAT(c.data_hora_checkin, '%H:%i') AS hora_checkin,
                c.metodo,
                c.status,
                c.motivo_bloqueio,
                a.id AS aluno_id,
                a.nome_completo AS aluno_nome,
                a.foto_perfil_url,
                m.nome AS modalidade_nome,
                t.nome AS turma_nome
            FROM checkins c
            JOIN alunos a ON a.id = c.aluno_id
            JOIN modalidades m ON m.id = c.modalidade_id
            LEFT JOIN turmas t ON t.id = c.turma_id
            ORDER BY c.data_hora_checkin DESC
            LIMIT 50
        `);
        res.json({ success: true, count: rows.length, data: rows });
    } catch (err) {
        console.error('Erro ao listar check-ins:', err);
        res.status(500).json({ success: false, error: 'Erro ao listar check-ins.' });
    }
});

// GET /api/checkins/aluno/:alunoId/calendario - Calendário mensal de presenças e faltas para a Aba 360° (equipe)
router.get('/aluno/:alunoId/calendario', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    const alunoId = parseInt(req.params.alunoId, 10);
    if (Number.isNaN(alunoId) || alunoId <= 0) {
        return res.status(400).json({ success: false, error: 'ID de aluno inválido.' });
    }

    try {
        const nowBr = checkinSmartService.getBrazilNowParts();

        const anoRaw = parseInt(String(req.query.ano || nowBr.ano), 10);
        const mesRaw = parseInt(String(req.query.mes || nowBr.mes), 10);
        const ano = (!Number.isNaN(anoRaw) && anoRaw >= 2020 && anoRaw <= 2100) ? anoRaw : nowBr.ano;
        const mes = (!Number.isNaN(mesRaw) && mesRaw >= 1 && mesRaw <= 12) ? mesRaw : nowBr.mes;

        const [alunoRows] = await pool.query(`
            SELECT id, nome_completo, DATE_FORMAT(created_at, '%Y-%m-%d') AS data_cadastro
            FROM alunos
            WHERE id = ? AND deleted_at IS NULL
            LIMIT 1
        `, [alunoId]);

        if (alunoRows.length === 0) {
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }

        const [checkinsRows] = await pool.query(`
            SELECT
                c.id,
                c.data_hora_checkin,
                DATE_FORMAT(c.data_hora_checkin, '%Y-%m-%d') AS data_local,
                DATE_FORMAT(c.data_hora_checkin, '%H:%i') AS hora_local,
                c.metodo,
                c.status,
                m.nome AS modalidade_nome,
                t.nome AS turma_nome
            FROM checkins c
            JOIN modalidades m ON m.id = c.modalidade_id
            LEFT JOIN turmas t ON t.id = c.turma_id
            WHERE c.aluno_id = ?
              AND YEAR(c.data_hora_checkin) = ?
              AND MONTH(c.data_hora_checkin) = ?
            ORDER BY c.data_hora_checkin DESC, c.id DESC
        `, [alunoId, ano, mes]);

        const calendario = checkinSmartService.buildAttendanceCalendarMonth(ano, mes, checkinsRows, {
            todayIso: nowBr.dateIso,
            dataCadastro: alunoRows[0].data_cadastro
        });

        res.json({
            success: true,
            data: {
                ano,
                mes,
                hoje: nowBr.dateIso,
                data_cadastro: alunoRows[0].data_cadastro,
                checkins: checkinsRows,
                calendario
            }
        });
    } catch (err) {
        console.error('Erro ao carregar calendário de presenças:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao consultar calendário de presenças.' });
    }
});

// POST /api/checkins - Registrar novo check-in / presença (equipe)
router.post('/', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    try {
        const alunoId = parseInt(req.body?.aluno_id, 10);
        if (Number.isNaN(alunoId) || alunoId <= 0) {
            return res.status(400).json({ success: false, error: 'Aluno inválido ou não informado.' });
        }

        const rawMetodo = typeof req.body?.metodo === 'string' ? req.body.metodo.trim() : 'manual_professor';
        const metodo = ALLOWED_METHODS.has(rawMetodo) ? rawMetodo : 'manual_professor';
        const rapido = Boolean(req.body?.rapido);
        const registroAvulso = Boolean(req.body?.registro_avulso);
        const nowBr = checkinSmartService.getBrazilNowParts();
        await ensureCheckinsAvulsoColumn();

        const hasExplicitDate = req.body?.data_checkin !== undefined && req.body?.data_checkin !== null && String(req.body.data_checkin).trim() !== '';
        const resolvedDt = checkinSmartService.resolveRetroactiveCheckinDateTime({
            data_checkin: req.body?.data_checkin,
            hora_checkin: req.body?.hora_checkin
        });
        if (!resolvedDt.valid) {
            return res.status(400).json({ success: false, error: resolvedDt.error });
        }

        if (hasExplicitDate || resolvedDt.isRetroactive) {
            if (!req.user || !['admin', 'professor', 'recepcao'].includes(req.user.cargo)) {
                return res.status(403).json({
                    success: false,
                    error: 'Sem permissão para registrar presença em data específica.'
                });
            }
        }

        // Verifica status do aluno
        const [alunos] = await pool.query(
            'SELECT id, status, nome_completo, foto_perfil_url FROM alunos WHERE id = ? AND deleted_at IS NULL',
            [alunoId]
        );
        if (alunos.length === 0) {
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }
        const aluno = alunos[0];

        // Se for check-in rápido por duplo clique, evita duplicação no mesmo dia (fuso GMT-3)
        if (rapido) {
            const [existingToday] = await pool.query(`
                SELECT
                    c.id,
                    c.aluno_id,
                    c.modalidade_id,
                    c.turma_id,
                    c.data_hora_checkin,
                    DATE_FORMAT(c.data_hora_checkin, '%Y-%m-%d') AS data_local,
                    DATE_FORMAT(c.data_hora_checkin, '%H:%i') AS hora_checkin,
                    c.metodo,
                    c.status,
                    c.motivo_bloqueio,
                    a.nome_completo AS aluno_nome,
                    a.foto_perfil_url,
                    m.nome AS modalidade_nome
                FROM checkins c
                JOIN alunos a ON a.id = c.aluno_id
                JOIN modalidades m ON m.id = c.modalidade_id
                WHERE c.aluno_id = ? AND DATE(c.data_hora_checkin) = ?
                ORDER BY c.id DESC
                LIMIT 1
            `, [alunoId, resolvedDt.dateIso]);

            if (existingToday.length > 0) {
                return res.status(200).json({
                    success: true,
                    already_checked_in: true,
                    id: existingToday[0].id,
                    status: existingToday[0].status,
                    motivo_bloqueio: existingToday[0].motivo_bloqueio,
                    checkin: existingToday[0],
                    message: `${aluno.nome_completo} já possui check-in registrado hoje às ${existingToday[0].hora_checkin}.`
                });
            }
        }

        // Resolve modalidade automaticamente se omitida
        let modalidadeId = parseInt(req.body?.modalidade_id, 10);
        if (Number.isNaN(modalidadeId) || modalidadeId <= 0) {
            modalidadeId = await resolveDefaultModalidadeForAluno(alunoId);
        }
        if (!modalidadeId) {
            return res.status(400).json({ success: false, error: 'Nenhuma modalidade ativa encontrada para registrar o check-in.' });
        }

        const rawTurmaId = req.body?.turma_id;
        const parsedTurmaId = (rawTurmaId !== undefined && rawTurmaId !== null && String(rawTurmaId).trim() !== '')
            ? parseInt(String(rawTurmaId), 10)
            : null;
        let turmaId = (parsedTurmaId && !Number.isNaN(parsedTurmaId) && parsedTurmaId > 0) ? parsedTurmaId : null;

        // Check-in rápido clicando na foto: exige estar dentro da grade de horários cadastrados
        if (rapido && !registroAvulso) {
            const [turmasAtivas] = await pool.query(`
                SELECT id, modalidade_id, nome, dias_semana,
                       TIME_FORMAT(horario_inicio, '%H:%i') AS horario_inicio,
                       TIME_FORMAT(horario_fim, '%H:%i') AS horario_fim
                FROM turmas
                WHERE ativo = 1
                ORDER BY horario_inicio ASC, id ASC
            `);
            if (turmasAtivas.length > 0) {
                const checkinMinutes = checkinSmartService.parseTimeToMinutes(resolvedDt.timeHm);
                const scheduleCheck = checkinSmartService.findActiveScheduledTurma(turmasAtivas, {
                    dateIso: resolvedDt.dateIso,
                    minutesOfDay: checkinMinutes !== null ? checkinMinutes : nowBr.minutesOfDay,
                    modalidadeId
                });
                if (!scheduleCheck.inSchedule) {
                    return res.status(409).json({
                        success: false,
                        code: 'OUTSIDE_SCHEDULE',
                        requires_manual: true,
                        error: 'Horário atual fora da grade de aulas cadastradas. Use o registro manual para vincular uma turma ou registrar aula avulsa/particular.'
                    });
                }
                if (!turmaId && scheduleCheck.activeTurma) {
                    turmaId = Number(scheduleCheck.activeTurma.id);
                }
            }
        }

        if (registroAvulso) {
            turmaId = null;
        }

        let faturasAtrasadas = 0;
        if (!['bloqueado', 'trancado', 'inativo'].includes(aluno.status)) {
            const [atrasos] = await pool.query(`
                SELECT COUNT(*) AS total_atrasadas 
                FROM faturas 
                WHERE aluno_id = ? AND (status = 'atrasado' OR (status = 'pendente' AND data_vencimento < ?))
            `, [alunoId, nowBr.dateIso]);
            faturasAtrasadas = atrasos[0].total_atrasadas;
        }

        const { status: statusCheckin, motivoBloqueio } = evaluateCheckinEligibility(aluno.status, faturasAtrasadas);

        const [result] = await pool.query(`
            INSERT INTO checkins (aluno_id, modalidade_id, turma_id, registro_avulso, data_hora_checkin, metodo, status, motivo_bloqueio, validado_por_usuario_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [alunoId, modalidadeId, turmaId, registroAvulso ? 1 : 0, resolvedDt.sqlDateTime, metodo, statusCheckin, motivoBloqueio, req.user ? req.user.id : null]);

        const [createdRows] = await pool.query(`
            SELECT
                c.id,
                c.aluno_id,
                c.modalidade_id,
                c.turma_id,
                COALESCE(c.registro_avulso, 0) AS registro_avulso,
                c.data_hora_checkin,
                DATE_FORMAT(c.data_hora_checkin, '%Y-%m-%d') AS data_local,
                DATE_FORMAT(c.data_hora_checkin, '%H:%i') AS hora_checkin,
                c.metodo,
                c.status,
                c.motivo_bloqueio,
                a.nome_completo AS aluno_nome,
                a.foto_perfil_url,
                m.nome AS modalidade_nome,
                t.nome AS turma_nome
            FROM checkins c
            JOIN alunos a ON a.id = c.aluno_id
            JOIN modalidades m ON m.id = c.modalidade_id
            LEFT JOIN turmas t ON t.id = c.turma_id
            WHERE c.id = ?
            LIMIT 1
        `, [result.insertId]);

        const [ry, rm, rd] = resolvedDt.dateIso.split('-');
        const brDateFormatted = `${rd}/${rm}/${ry}`;
        const successMsg = statusCheckin === 'aprovado'
            ? (resolvedDt.isRetroactive
                ? `Presença de ${aluno.nome_completo} registrada para ${brDateFormatted} às ${resolvedDt.timeHm}!`
                : `Presença de ${aluno.nome_completo} confirmada com sucesso!`)
            : `Check-in ${statusCheckin}: ${motivoBloqueio}`;

        res.status(201).json({
            success: true,
            id: result.insertId,
            status: statusCheckin,
            motivo_bloqueio: motivoBloqueio,
            checkin: createdRows[0] || null,
            message: successMsg
        });
    } catch (err) {
        console.error('Erro ao registrar check-in:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao registrar check-in.' });
    }
});

// GET /api/checkins/turmas - Listar turmas ativas (equipe)
router.get('/turmas', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    try {
        const [turmas] = await pool.query(`
            SELECT
                t.*,
                TIME_FORMAT(t.horario_inicio, '%H:%i') AS horario_inicio_hm,
                TIME_FORMAT(t.horario_fim, '%H:%i') AS horario_fim_hm,
                m.nome AS modalidade_nome,
                ue.nome AS professor_nome
            FROM turmas t
            JOIN modalidades m ON m.id = t.modalidade_id
            LEFT JOIN usuarios_equipe ue ON ue.id = t.professor_id
            WHERE t.ativo = 1
            ORDER BY m.nome ASC, t.horario_inicio ASC, t.nome ASC
        `);
        res.json({ success: true, data: turmas });
    } catch (err) {
        console.error('Erro ao listar turmas:', err);
        res.status(500).json({ success: false, error: 'Erro ao listar turmas.' });
    }
});

// POST /api/checkins/turmas - Cadastrar nova turma com dias da semana e horários (admin/professor)
router.post('/turmas', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const validation = checkinSmartService.validateTurmaPayload(req.body || {});
        if (!validation.valid) {
            return res.status(400).json({ success: false, error: validation.error });
        }

        const d = validation.data;
        const [modRows] = await pool.query('SELECT id FROM modalidades WHERE id = ? LIMIT 1', [d.modalidade_id]);
        if (modRows.length === 0) {
            return res.status(400).json({ success: false, error: 'Modalidade não encontrada.' });
        }

        if (d.professor_id) {
            const [profRows] = await pool.query(
                "SELECT id FROM usuarios_equipe WHERE id = ? AND ativo = 1 AND cargo IN ('professor', 'admin') LIMIT 1",
                [d.professor_id]
            );
            if (profRows.length === 0) {
                return res.status(400).json({ success: false, error: 'Professor não encontrado ou inativo.' });
            }
        }

        const [result] = await pool.query(`
            INSERT INTO turmas (modalidade_id, professor_id, nome, dias_semana, horario_inicio, horario_fim, capacidade_maxima, ativo)
            VALUES (?, ?, ?, ?, ?, ?, ?, 1)
        `, [d.modalidade_id, d.professor_id, d.nome, d.dias_semana, d.horario_inicio, d.horario_fim, d.capacidade_maxima]);

        const [rows] = await pool.query(`
            SELECT
                t.*,
                TIME_FORMAT(t.horario_inicio, '%H:%i') AS horario_inicio_hm,
                TIME_FORMAT(t.horario_fim, '%H:%i') AS horario_fim_hm,
                m.nome AS modalidade_nome,
                ue.nome AS professor_nome
            FROM turmas t
            JOIN modalidades m ON m.id = t.modalidade_id
            LEFT JOIN usuarios_equipe ue ON ue.id = t.professor_id
            WHERE t.id = ?
            LIMIT 1
        `, [result.insertId]);

        res.status(201).json({
            success: true,
            data: rows[0] || { id: result.insertId, ...d },
            message: `Turma "${d.nome}" cadastrada com sucesso!`
        });
    } catch (err) {
        console.error('Erro ao cadastrar turma:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao cadastrar turma.' });
    }
});

// PUT /api/checkins/turmas/:id - Editar turma (dias e horários)
router.put('/turmas/:id', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    const turmaId = parseInt(req.params.id, 10);
    if (Number.isNaN(turmaId) || turmaId <= 0) {
        return res.status(400).json({ success: false, error: 'ID de turma inválido.' });
    }

    try {
        const validation = checkinSmartService.validateTurmaPayload(req.body || {});
        if (!validation.valid) {
            return res.status(400).json({ success: false, error: validation.error });
        }

        const d = validation.data;
        const [modRows] = await pool.query('SELECT id FROM modalidades WHERE id = ? LIMIT 1', [d.modalidade_id]);
        if (modRows.length === 0) {
            return res.status(400).json({ success: false, error: 'Modalidade não encontrada.' });
        }

        const [result] = await pool.query(`
            UPDATE turmas
            SET modalidade_id = ?, professor_id = ?, nome = ?, dias_semana = ?, horario_inicio = ?, horario_fim = ?, capacidade_maxima = ?
            WHERE id = ? AND ativo = 1
        `, [d.modalidade_id, d.professor_id, d.nome, d.dias_semana, d.horario_inicio, d.horario_fim, d.capacidade_maxima, turmaId]);

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, error: 'Turma não encontrada.' });
        }

        const [rows] = await pool.query(`
            SELECT
                t.*,
                TIME_FORMAT(t.horario_inicio, '%H:%i') AS horario_inicio_hm,
                TIME_FORMAT(t.horario_fim, '%H:%i') AS horario_fim_hm,
                m.nome AS modalidade_nome,
                ue.nome AS professor_nome
            FROM turmas t
            JOIN modalidades m ON m.id = t.modalidade_id
            LEFT JOIN usuarios_equipe ue ON ue.id = t.professor_id
            WHERE t.id = ?
            LIMIT 1
        `, [turmaId]);

        res.json({
            success: true,
            data: rows[0] || { id: turmaId, ...d },
            message: `Turma "${d.nome}" atualizada com sucesso!`
        });
    } catch (err) {
        console.error('Erro ao atualizar turma:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao atualizar turma.' });
    }
});

// DELETE /api/checkins/turmas/:id - Desativa turma preservando histórico de check-ins
router.delete('/turmas/:id', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    const turmaId = parseInt(req.params.id, 10);
    if (Number.isNaN(turmaId) || turmaId <= 0) {
        return res.status(400).json({ success: false, error: 'ID de turma inválido.' });
    }

    try {
        const [result] = await pool.query(
            'UPDATE turmas SET ativo = 0 WHERE id = ? AND ativo = 1',
            [turmaId]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, error: 'Turma não encontrada.' });
        }

        res.json({
            success: true,
            id: turmaId,
            message: 'Turma removida da lista ativa com sucesso!'
        });
    } catch (err) {
        console.error('Erro ao remover turma:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao remover turma.' });
    }
});

// GET /api/checkins/faltas-consecutivas - Ranking de alunos com mais faltas em sequência
router.get('/faltas-consecutivas', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    try {
        const statusParam = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : 'ativo';
        const minFaltas = Number.isFinite(Number(req.query.min_faltas))
            ? Math.max(0, parseInt(String(req.query.min_faltas), 10))
            : 0;
        const busca = typeof req.query.busca === 'string' ? req.query.busca.trim() : '';
        const envioParam = typeof req.query.envio === 'string' ? req.query.envio.trim().toLowerCase() : 'todos';
        const envioFiltro = ['todos', 'nao_enviados', 'enviados'].includes(envioParam) ? envioParam : 'todos';

        const nowBr = checkinSmartService.getBrazilNowParts();
        const { students, turmas, status } = await absenceTrackingService.fetchStudentsForAbsenceReport(pool, {
            status: statusParam
        });

        const alertsMap = await absenceTrackingService
            .fetchLatestAbsenceAlertsMap(pool, students.map(s => s.id))
            .catch(() => new Map());

        const rankingAll = absenceTrackingService.buildAbsenceRanking(students, turmas, {
            hojeIso: nowBr.dateIso,
            minFaltas,
            busca,
            alertsMap
        });

        const jaNotificados = rankingAll.filter(r => Boolean(r.mensagem_enviada)).length;
        const pendentesEnvio = rankingAll.length - jaNotificados;
        const ranking = envioFiltro === 'todos'
            ? rankingAll
            : rankingAll.filter(r => (envioFiltro === 'enviados' ? Boolean(r.mensagem_enviada) : !r.mensagem_enviada));

        const config = await notificationConfigService.getConfig().catch(() => null);
        const autoRule = config?.regras?.alerta_faltas_consecutivas || {};

        const criticos = ranking.filter(r => r.nivel_risco === 'critico').length;
        const emAlerta = ranking.filter(r => ['critico', 'alerta'].includes(r.nivel_risco)).length;
        const somaFaltas = ranking.reduce((acc, r) => acc + Number(r.faltas_consecutivas || 0), 0);

        res.json({
            success: true,
            status_filtro: status,
            envio_filtro: envioFiltro,
            data_referencia: nowBr.dateIso,
            count: ranking.length,
            data: ranking,
            resumo: {
                total: ranking.length,
                criticos,
                em_alerta: emAlerta,
                ja_notificados: jaNotificados,
                pendentes_envio: pendentesEnvio,
                media_faltas: ranking.length > 0 ? Number((somaFaltas / ranking.length).toFixed(1)) : 0,
                alerta_automatico: {
                    ativo: Boolean(autoRule.ativo),
                    dias_sem_treino: Number(autoRule.dias_sem_treino || 7),
                    intervalo_reenvio_dias: Number(autoRule.intervalo_reenvio_dias || 7),
                    mensagem_padrao: autoRule.mensagem_aluno || ''
                }
            }
        });
    } catch (err) {
        console.error('[Checkins] Erro ao consultar faltas consecutivas:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao consultar faltas em sequência.' });
    }
});

// POST /api/checkins/faltas-consecutivas/:alunoId/notificar - Envia mensagem direta de ausência para um aluno
router.post('/faltas-consecutivas/:alunoId/notificar', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    const alunoId = parseInt(req.params.alunoId, 10);
    if (!Number.isInteger(alunoId) || alunoId <= 0) {
        return res.status(400).json({ success: false, error: 'ID do aluno inválido.' });
    }

    const enviarWhatsapp = req.body?.enviar_whatsapp !== false;
    const enviarEmail = Boolean(req.body?.enviar_email);
    const incluirLink = req.body?.incluir_link !== false;
    const titulo = typeof req.body?.titulo === 'string' && req.body.titulo.trim()
        ? req.body.titulo.trim().slice(0, 120)
        : 'Sentimos sua falta nos treinos!';
    const rawMensagem = typeof req.body?.mensagem === 'string' ? req.body.mensagem.trim() : '';

    if (!enviarWhatsapp && !enviarEmail) {
        return res.status(400).json({ success: false, error: 'Selecione pelo menos um canal (WhatsApp ou E-mail).' });
    }
    if (!rawMensagem || rawMensagem.length > 1500) {
        return res.status(400).json({ success: false, error: 'Informe uma mensagem válida (até 1500 caracteres).' });
    }

    try {
        await whatsappService.ensureWhatsAppColumn().catch(() => {});
        const [rows] = await pool.query(
            `SELECT id, nome_completo, email, telefone_whatsapp, COALESCE(receber_whatsapp, 1) AS receber_whatsapp
             FROM alunos
             WHERE id = ? AND deleted_at IS NULL
             LIMIT 1`,
            [alunoId]
        );

        if (rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }

        const aluno = rows[0];
        const primeiroNome = String(aluno.nome_completo || '').trim().split(/\s+/)[0] || 'Atleta';
        const config = await notificationConfigService.getConfig().catch(() => ({ portal_url: 'https://gestor.procombate.com' }));
        const portalUrl = config?.portal_url || 'https://gestor.procombate.com';

        const rendered = notificationConfigService.renderTemplate(
            rawMensagem,
            {
                nome: primeiroNome,
                nome_completo: aluno.nome_completo,
                email: aluno.email || '',
                telefone: aluno.telefone_whatsapp || '',
                faltas: req.body?.faltas !== undefined ? String(req.body.faltas) : '',
                dias_sem_treinar: req.body?.dias_sem_treinar !== undefined ? String(req.body.dias_sem_treinar) : '',
                ultimo_checkin: req.body?.ultimo_checkin ? String(req.body.ultimo_checkin) : ''
            },
            { includeLink: incluirLink, portalUrl }
        );

        const waResult = { enviado: false, ignorado: false, erro: null };
        const emailResult = { enviado: false, erro: null };

        if (enviarWhatsapp) {
            if (aluno.receber_whatsapp === 0) {
                waResult.ignorado = true;
                waResult.erro = 'Aluno optou por não receber WhatsApp.';
            } else {
                const waRes = await whatsappService.sendTextMessage(
                    aluno.telefone_whatsapp,
                    rendered,
                    'alerta_falta_manual',
                    { simulateTyping: true }
                );
                if (waRes?.success) waResult.enviado = true;
                else if (waRes?.skipped) {
                    waResult.ignorado = true;
                    waResult.erro = waRes.reason || 'WhatsApp indisponível.';
                } else {
                    waResult.erro = waRes?.error || 'Falha ao enviar WhatsApp.';
                }
            }
        }

        if (enviarEmail) {
            if (!aluno.email || !String(aluno.email).includes('@')) {
                emailResult.erro = 'Aluno não possui e-mail válido cadastrado.';
            } else {
                const mailRes = await emailService.sendNotificationEmail({
                    toEmail: aluno.email,
                    nomeDestinatario: aluno.nome_completo,
                    badgeText: 'FREQUÊNCIA',
                    titulo,
                    assunto: `${titulo} — PRO COMBATE`,
                    mensagem: notificationConfigService.stripWhatsAppFormatting(rendered),
                    ctaLabel: incluirLink ? 'Acessar gestor.procombate.com' : '',
                    ctaUrl: incluirLink ? portalUrl : ''
                });
                if (mailRes?.success || mailRes?.sent) emailResult.enviado = true;
                else emailResult.erro = mailRes?.error || 'Falha no envio do e-mail.';
            }
        }

        const partes = [];
        if (enviarWhatsapp) {
            partes.push(waResult.enviado ? 'WhatsApp enviado' : `WhatsApp não enviado (${waResult.erro || 'indisponível'})`);
        }
        if (enviarEmail) {
            partes.push(emailResult.enviado ? 'E-mail enviado' : `E-mail não enviado (${emailResult.erro || 'indisponível'})`);
        }

        let registroEnvio = null;
        if (waResult.enviado || emailResult.enviado) {
            try {
                const [lastCheckinRows] = await pool.query(
                    "SELECT DATE_FORMAT(MAX(DATE(data_hora_checkin)), '%Y-%m-%d') AS ultimo_checkin FROM checkins WHERE aluno_id = ? AND status = 'aprovado'",
                    [alunoId]
                );
                const ultimoCheckinDb = lastCheckinRows?.[0]?.ultimo_checkin || null;
                const canais = [
                    waResult.enviado ? 'whatsapp' : null,
                    emailResult.enviado ? 'email' : null
                ].filter(Boolean).join(',');

                registroEnvio = await absenceTrackingService.recordAbsenceMessageSent(pool, {
                    alunoId,
                    ultimoCheckinData: ultimoCheckinDb,
                    diasSemTreinar: Number(req.body?.dias_sem_treinar || 0),
                    faltasConsecutivas: Number(req.body?.faltas || 0),
                    origem: 'manual',
                    enviadoPorNome: req.user?.nome || 'Equipe',
                    canais
                });
            } catch (recErr) {
                console.warn('[Checkins] Aviso ao registrar marcação de envio de ausência:', recErr.message);
            }
        }

        res.json({
            success: true,
            message: `Notificação processada para ${aluno.nome_completo}: ${partes.join(' | ')}.`,
            data: {
                aluno_id: alunoId,
                whatsapp: waResult,
                email: emailResult,
                mensagem_marcada: Boolean(waResult.enviado || emailResult.enviado),
                enviado_em: registroEnvio?.enviado_em || null
            }
        });
    } catch (err) {
        console.error('[Checkins] Erro ao notificar ausência:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao enviar mensagem de ausência.' });
    }
});

// POST /api/checkins/faltas-consecutivas/:alunoId/marcar-enviado - Marca envio externo (ex.: WhatsApp Web) para evitar duplicidade
router.post('/faltas-consecutivas/:alunoId/marcar-enviado', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    const alunoId = parseInt(req.params.alunoId, 10);
    if (!Number.isInteger(alunoId) || alunoId <= 0) {
        return res.status(400).json({ success: false, error: 'ID do aluno inválido.' });
    }

    try {
        const [rows] = await pool.query(
            'SELECT id FROM alunos WHERE id = ? AND deleted_at IS NULL LIMIT 1',
            [alunoId]
        );
        if (rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }

        const [lastCheckinRows] = await pool.query(
            "SELECT DATE_FORMAT(MAX(DATE(data_hora_checkin)), '%Y-%m-%d') AS ultimo_checkin FROM checkins WHERE aluno_id = ? AND status = 'aprovado'",
            [alunoId]
        );
        const ultimoCheckinDb = lastCheckinRows?.[0]?.ultimo_checkin || null;

        const registro = await absenceTrackingService.recordAbsenceMessageSent(pool, {
            alunoId,
            ultimoCheckinData: ultimoCheckinDb,
            diasSemTreinar: Number(req.body?.dias_sem_treinar || 0),
            faltasConsecutivas: Number(req.body?.faltas || 0),
            origem: 'whatsapp_web',
            enviadoPorNome: req.user?.nome || 'Equipe',
            canais: 'whatsapp_web'
        });

        return res.json({
            success: true,
            message: 'Envio registrado com sucesso!',
            data: registro
        });
    } catch (err) {
        console.error('[Checkins] Erro ao marcar envio de ausência:', err);
        return res.status(500).json({ success: false, error: 'Erro interno ao registrar marcação de envio.' });
    }
});

// DELETE /api/checkins/:id - Desfaz um check-in registrado (admin, professor, recepcao)
router.delete('/:id', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    const checkinId = parseInt(req.params.id, 10);
    if (Number.isNaN(checkinId) || checkinId <= 0) {
        return res.status(400).json({ success: false, error: 'ID de check-in inválido.' });
    }

    try {
        const [rows] = await pool.query(`
            SELECT c.id, c.aluno_id, a.nome_completo
            FROM checkins c
            LEFT JOIN alunos a ON a.id = c.aluno_id
            WHERE c.id = ?
            LIMIT 1
        `, [checkinId]);

        if (rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Registro de check-in não encontrado.' });
        }

        await pool.query('DELETE FROM checkins WHERE id = ?', [checkinId]);

        res.json({
            success: true,
            id: checkinId,
            aluno_id: Number(rows[0].aluno_id),
            message: `Check-in de ${rows[0].nome_completo || 'aluno'} desfeito com sucesso!`
        });
    } catch (err) {
        console.error('Erro ao desfazer check-in:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao desfazer check-in.' });
    }
});

module.exports = router;
