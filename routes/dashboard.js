const express = require('express');
const router = express.Router();
const pool = require('../db/connection');
const { authenticateToken, authorizeRoles } = require('../middlewares/auth');
const checkinSmartService = require('../services/checkinSmartService');
const studentStatusService = require('../services/studentStatusService');

// GET /api/dashboard/stats - Métricas gerais consolidadas (exclusivo equipe)
router.get('/stats', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    try {
        await studentStatusService.syncAutoInactiveStudents(pool).catch(() => {});

        const nowParts = checkinSmartService.getBrazilNowParts();
        const hojeIso = nowParts.dateIso;
        const competenciaAtual = hojeIso.slice(0, 7);

        // 1. Contagens gerais de alunos por status
        const [statusCounts] = await pool.query(`
            SELECT 
                COUNT(*) AS total_alunos,
                SUM(CASE WHEN status = 'ativo' THEN 1 ELSE 0 END) AS ativos,
                SUM(CASE WHEN status = 'inativo' THEN 1 ELSE 0 END) AS inativos,
                SUM(CASE WHEN status = 'trancado' THEN 1 ELSE 0 END) AS trancados,
                SUM(CASE WHEN status = 'bloqueado' THEN 1 ELSE 0 END) AS bloqueados,
                SUM(CASE WHEN status = 'experimental' THEN 1 ELSE 0 END) AS experimentais,
                SUM(CASE WHEN TIMESTAMPDIFF(YEAR, data_nascimento, ?) < 18 THEN 1 ELSE 0 END) AS menores_idade
            FROM alunos
            WHERE deleted_at IS NULL
        `, [hojeIso]);

        // 2. Presenças hoje e últimos 7 dias no fuso GMT-3 (apenas alunos fora da lixeira)
        const [presencas] = await pool.query(`
            SELECT 
                SUM(CASE WHEN DATE(c.data_hora_checkin) = ? AND c.status = 'aprovado' THEN 1 ELSE 0 END) AS checkins_hoje,
                SUM(CASE WHEN DATE(c.data_hora_checkin) >= DATE_SUB(?, INTERVAL 6 DAY) AND c.status = 'aprovado' THEN 1 ELSE 0 END) AS checkins_semana
            FROM checkins c
            JOIN alunos a ON a.id = c.aluno_id AND a.deleted_at IS NULL
        `, [hojeIso, hojeIso]);

        // 3. Faturas: pagos no mês, vencidos (inadimplentes) e em aberto / a vencer
        const [financeiroRows] = await pool.query(`
            SELECT 
                COUNT(DISTINCT CASE WHEN f.status = 'atrasado' OR (f.status = 'pendente' AND f.data_vencimento < ?) THEN f.aluno_id END) AS alunos_inadimplentes,
                SUM(CASE WHEN f.status = 'pago' AND f.competencia = ? THEN f.valor_pago ELSE 0 END) AS receita_mes,
                SUM(CASE WHEN f.status = 'atrasado' OR (f.status = 'pendente' AND f.data_vencimento < ?) THEN f.valor_original ELSE 0 END) AS valor_em_atraso,
                COUNT(DISTINCT CASE WHEN f.status = 'pendente' AND f.data_vencimento >= ? THEN f.aluno_id END) AS alunos_a_vencer,
                SUM(CASE WHEN f.status = 'pendente' AND f.data_vencimento >= ? THEN 1 ELSE 0 END) AS faturas_a_vencer,
                SUM(CASE WHEN f.status = 'pendente' AND f.data_vencimento >= ? THEN f.valor_original ELSE 0 END) AS valor_a_vencer,
                SUM(CASE WHEN f.status = 'pendente' AND f.data_vencimento >= ? AND f.competencia = ? THEN 1 ELSE 0 END) AS faturas_a_vencer_mes,
                SUM(CASE WHEN f.status = 'pendente' AND f.data_vencimento >= ? AND f.competencia = ? THEN f.valor_original ELSE 0 END) AS valor_a_vencer_mes
            FROM faturas f
            JOIN alunos a ON a.id = f.aluno_id AND a.deleted_at IS NULL
        `, [
            hojeIso,
            competenciaAtual,
            hojeIso,
            hojeIso,
            hojeIso,
            hojeIso,
            hojeIso,
            competenciaAtual,
            hojeIso,
            competenciaAtual
        ]);
        const financeiro = {
            ...(financeiroRows[0] || {}),
            competencia_atual: competenciaAtual
        };

        // 4. Distribuição de alunos ativos por modalidade (considera graduação atual OU matrícula ativa na modalidade)
        const [modalidadesDist] = await pool.query(`
            SELECT 
                m.id,
                m.nome,
                COUNT(DISTINCT a.id) AS total_alunos
            FROM modalidades m
            LEFT JOIN (
                SELECT DISTINCT a_inner.id, ag.modalidade_id
                FROM alunos a_inner
                JOIN aluno_graduacoes ag ON ag.aluno_id = a_inner.id AND ag.atual = 1
                WHERE a_inner.status = 'ativo' AND a_inner.deleted_at IS NULL
                UNION
                SELECT DISTINCT a_inner.id, pm.modalidade_id
                FROM alunos a_inner
                JOIN matriculas mat ON mat.aluno_id = a_inner.id AND mat.status = 'ativa'
                JOIN planos_modalidades pm ON pm.plano_id = mat.plano_id
                WHERE a_inner.status = 'ativo' AND a_inner.deleted_at IS NULL
            ) AS rel ON rel.modalidade_id = m.id
            LEFT JOIN alunos a ON a.id = rel.id
            WHERE m.ativo = 1
            GROUP BY m.id
            ORDER BY total_alunos DESC, m.nome ASC
        `);

        // 5. Presenças por dia nos últimos 7 dias corridos (sempre retorna as 7 datas, sem trava/limite artificial)
        const [graficoFrequencia] = await pool.query(`
            SELECT
                DATE_FORMAT(dias.dia_data, '%d/%m') AS dia,
                DATE_FORMAT(dias.dia_data, '%Y-%m-%d') AS data_iso,
                COUNT(DISTINCT CASE WHEN a.id IS NOT NULL THEN c.id END) AS total
            FROM (
                SELECT DATE_SUB(?, INTERVAL 6 DAY) AS dia_data
                UNION ALL SELECT DATE_SUB(?, INTERVAL 5 DAY)
                UNION ALL SELECT DATE_SUB(?, INTERVAL 4 DAY)
                UNION ALL SELECT DATE_SUB(?, INTERVAL 3 DAY)
                UNION ALL SELECT DATE_SUB(?, INTERVAL 2 DAY)
                UNION ALL SELECT DATE_SUB(?, INTERVAL 1 DAY)
                UNION ALL SELECT ?
            ) AS dias
            LEFT JOIN checkins c
                ON DATE(c.data_hora_checkin) = dias.dia_data
                AND c.status = 'aprovado'
            LEFT JOIN alunos a
                ON a.id = c.aluno_id
                AND a.deleted_at IS NULL
            GROUP BY dias.dia_data
            ORDER BY dias.dia_data ASC
        `, [hojeIso, hojeIso, hojeIso, hojeIso, hojeIso, hojeIso, hojeIso]);

        // 6. Alunos que mais treinam nos últimos 30 dias (top 5 assíduos)
        const [topAssiduos] = await pool.query(`
            SELECT 
                a.id,
                a.nome_completo,
                a.foto_perfil_url,
                COUNT(c.id) AS total_treinos
            FROM alunos a
            JOIN checkins c ON c.aluno_id = a.id AND c.status = 'aprovado'
            WHERE a.deleted_at IS NULL AND DATE(c.data_hora_checkin) >= DATE_SUB(?, INTERVAL 29 DAY)
            GROUP BY a.id
            ORDER BY total_treinos DESC, a.nome_completo ASC
            LIMIT 5
        `, [hojeIso]);

        // 7. Distribuição por Graduação (Prajied / Faixa) e por Horário/Turma (visão gerencial para modalidade única)
        let graduacoesDist = [];
        try {
            const [gradRows] = await pool.query(`
                SELECT
                    gn.id,
                    gn.nome,
                    gn.cor_hex_primaria,
                    gn.cor_hex_secundaria,
                    gn.ordem_hierarquica,
                    m.nome AS modalidade_nome,
                    COUNT(DISTINCT a.id) AS total_alunos
                FROM graduacoes_niveis gn
                JOIN modalidades m ON m.id = gn.modalidade_id AND m.ativo = 1
                JOIN aluno_graduacoes ag ON ag.graduacao_nivel_id = gn.id AND ag.atual = 1
                JOIN alunos a ON a.id = ag.aluno_id AND a.status = 'ativo' AND a.deleted_at IS NULL
                GROUP BY gn.id
                ORDER BY gn.ordem_hierarquica ASC, total_alunos DESC
            `);
            graduacoesDist = gradRows;
        } catch (gradErr) {
            console.warn('Aviso ao agrupar alunos por graduação no dashboard:', gradErr.message);
        }

        let horariosDist = [];
        try {
            const [[turmasAtivas], [checkinHorRows]] = await Promise.all([
                pool.query(`
                    SELECT id, modalidade_id, nome, dias_semana,
                           TIME_FORMAT(horario_inicio, '%H:%i') AS horario_inicio,
                           TIME_FORMAT(horario_fim, '%H:%i') AS horario_fim
                    FROM turmas
                    WHERE ativo = 1
                    ORDER BY horario_inicio ASC, id ASC
                `),
                pool.query(`
                    SELECT c.aluno_id, c.modalidade_id, c.turma_id,
                           COALESCE(c.registro_avulso, 0) AS registro_avulso,
                           DATE_FORMAT(c.data_hora_checkin, '%Y-%m-%d') AS data_local,
                           DATE_FORMAT(c.data_hora_checkin, '%H:%i') AS hora_local
                    FROM checkins c
                    JOIN alunos a ON a.id = c.aluno_id AND a.deleted_at IS NULL
                    WHERE c.status = 'aprovado'
                      AND DATE(c.data_hora_checkin) >= DATE_SUB(?, INTERVAL 29 DAY)
                `, [hojeIso]).catch(async () => {
                    // Fallback seguro caso a coluna registro_avulso ainda não tenha sido migrada no banco
                    return pool.query(`
                        SELECT c.aluno_id, c.modalidade_id, c.turma_id,
                               0 AS registro_avulso,
                               DATE_FORMAT(c.data_hora_checkin, '%Y-%m-%d') AS data_local,
                               DATE_FORMAT(c.data_hora_checkin, '%H:%i') AS hora_local
                        FROM checkins c
                        JOIN alunos a ON a.id = c.aluno_id AND a.deleted_at IS NULL
                        WHERE c.status = 'aprovado'
                          AND DATE(c.data_hora_checkin) >= DATE_SUB(?, INTERVAL 29 DAY)
                    `, [hojeIso]);
                })
            ]);
            horariosDist = checkinSmartService.aggregateCheckinsByScheduledTurmas(checkinHorRows, turmasAtivas);
        } catch (horErr) {
            console.warn('Aviso ao agrupar check-ins por horário/turma no dashboard:', horErr.message);
        }

        // 8. Contagem de missões aguardando validação do professor/admin (não-bloqueante caso tabela ainda não exista)
        let missoesAguardando = 0;
        try {
            const [missoesRows] = await pool.query(`
                SELECT COUNT(*) AS aguardando_validacao
                FROM aluno_missoes am
                JOIN alunos a ON a.id = am.aluno_id AND a.deleted_at IS NULL
                WHERE am.status = 'aguardando_validacao'
            `);
            missoesAguardando = Number(missoesRows[0]?.aguardando_validacao || 0);
        } catch (missoesErr) {
            console.warn('Aviso ao contar missões aguardando validação:', missoesErr.message);
        }

        res.json({
            success: true,
            data: {
                alunos: statusCounts[0],
                presencas: presencas[0],
                financeiro,
                modalidades: modalidadesDist,
                graduacoes_dist: graduacoesDist,
                horarios_dist: horariosDist,
                frequencia_semanal: graficoFrequencia,
                top_assiduos: topAssiduos,
                pendencias: {
                    missoes_aguardando_validacao: missoesAguardando,
                    financeiro_inadimplentes: Number(financeiro?.alunos_inadimplentes || 0)
                }
            }
        });
    } catch (err) {
        console.error('Erro ao gerar estatísticas do dashboard:', err);
        res.status(500).json({ success: false, error: 'Erro ao gerar métricas do dashboard.' });
    }
});

module.exports = router;
