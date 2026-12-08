const express = require('express');
const router = express.Router();
const pool = require('../db/connection');
const { authenticateToken, authorizeRoles } = require('../middlewares/auth');
const MatriculaService = require('../services/matriculaService');
const { parseDueDay, normalizePaymentMethod } = require('../services/domainRules');
const notificationConfigService = require('../services/notificationConfigService');

async function notifyMatriculaStatus(matriculaId, status, detalhe) {
    try {
        const [rows] = await pool.query('SELECT aluno_id FROM matriculas WHERE id = ? LIMIT 1', [matriculaId]);
        if (rows.length > 0 && rows[0].aluno_id) {
            notificationConfigService.dispatchEvent('status_matricula_alterado', {
                alunoId: rows[0].aluno_id,
                variables: { status, detalhe },
                detalhes: [
                    { label: 'Situação', value: status },
                    { label: 'Detalhes', value: detalhe }
                ]
            });
        }
    } catch (err) {
        console.warn('[Matriculas] Falha ao preparar notificação de status:', err.message);
    }
}

// POST /api/planos/matriculas (ou /api/matriculas) - Criar ou renovar matrícula (admin e recepcao)
router.post('/', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const { aluno_id, plano_id, dia_vencimento, valor_acordado, desconto_motivo, forma_pagamento, debito_recorrente } = req.body;

        if (!aluno_id || !plano_id) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: 'Aluno e Plano são obrigatórios.' });
        }

        const parsedDueDay = parseDueDay(dia_vencimento);
        if (!parsedDueDay.valid) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: parsedDueDay.error });
        }

        const payCheck = normalizePaymentMethod(forma_pagamento, { defaultMethod: 'pix' });
        if (!payCheck.valid) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: payCheck.error });
        }

        const debitoRec = (payCheck.value === 'cartao_credito' && Boolean(debito_recorrente));

        const enrollResult = await MatriculaService.createEnrollmentWithInvoice(conn, {
            alunoId: aluno_id,
            planoId: plano_id,
            diaVencimento: parsedDueDay.value,
            valorAcordado: valor_acordado,
            descontoMotivo: desconto_motivo,
            formaPagamento: payCheck.value,
            debitoRecorrente: debitoRec,
            dueDateMode: 'keep_current_month'
        });

        await conn.commit();

        notificationConfigService.dispatchEvent('matricula_confirmada', {
            alunoId: Number(aluno_id),
            variables: { dia_vencimento: String(parsedDueDay.value) },
            detalhes: [
                { label: 'Forma de Pagamento', value: `${payCheck.label}${debitoRec ? ' (Débito Recorrente)' : ''}` },
                { label: 'Dia de Vencimento', value: `Todo dia ${parsedDueDay.value}` }
            ]
        });

        res.status(201).json({
            success: true,
            message: 'Matrícula efetuada com sucesso!',
            matricula_id: enrollResult.matriculaId,
            fatura_id: enrollResult.faturaId || null,
            forma_pagamento: enrollResult.formaPagamento,
            debito_recorrente: enrollResult.debitoRecorrente
        });
    } catch (err) {
        await conn.rollback();
        console.error('Erro ao efetuar matrícula:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao registrar matrícula.' });
    } finally {
        conn.release();
    }
});

// POST /api/planos/matriculas/:id/trancar - Trancar matrícula temporariamente (admin e recepcao)
router.post('/:id/trancar', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const { id } = req.params;
        const { motivo, data_retorno_prevista, cancelar_faturas_abertas = true } = req.body;

        if (!motivo || !String(motivo).trim()) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: 'O motivo do trancamento é obrigatório.' });
        }

        const result = await MatriculaService.lockEnrollment(conn, {
            matriculaId: id,
            motivo: String(motivo),
            dataRetornoPrevista: data_retorno_prevista,
            cancelarFaturasAbertas: cancelar_faturas_abertas
        });

        if (result.error) {
            await conn.rollback();
            return res.status(result.statusCode).json({ success: false, error: result.error });
        }

        await conn.commit();
        notifyMatriculaStatus(id, 'Matrícula Trancada', String(motivo).trim());
        res.json({
            success: true,
            message: 'Matrícula trancada com sucesso. O acesso aos treinos foi suspenso temporariamente.'
        });
    } catch (err) {
        await conn.rollback();
        console.error('Erro ao trancar matrícula:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao trancar matrícula.' });
    } finally {
        conn.release();
    }
});

// POST /api/planos/matriculas/:id/destrancar - Reativar matrícula trancada (admin e recepcao)
router.post('/:id/destrancar', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const { id } = req.params;

        const result = await MatriculaService.unlockEnrollment(conn, { matriculaId: id });
        if (result.error) {
            await conn.rollback();
            return res.status(result.statusCode).json({ success: false, error: result.error });
        }

        await conn.commit();
        notifyMatriculaStatus(id, 'Matrícula Reativada', 'Seu acesso aos treinos foi restabelecido.');
        res.json({
            success: true,
            message: 'Matrícula destrancada com sucesso! O acesso do aluno aos treinos foi restabelecido.'
        });
    } catch (err) {
        await conn.rollback();
        console.error('Erro ao destrancar matrícula:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao destrancar matrícula.' });
    } finally {
        conn.release();
    }
});

// POST /api/planos/matriculas/:id/cancelar - Cancelar contrato / matrícula (admin e recepcao)
router.post('/:id/cancelar', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const { id } = req.params;
        const { motivo, cancelar_faturas_abertas = true } = req.body;

        if (!motivo || !String(motivo).trim()) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: 'O motivo do cancelamento é obrigatório.' });
        }

        const result = await MatriculaService.cancelEnrollment(conn, {
            matriculaId: id,
            motivo: String(motivo),
            cancelarFaturasAbertas: cancelar_faturas_abertas
        });

        if (result.error) {
            await conn.rollback();
            return res.status(result.statusCode).json({ success: false, error: result.error });
        }

        await conn.commit();
        notifyMatriculaStatus(id, 'Matrícula Cancelada', String(motivo).trim());
        res.json({
            success: true,
            message: 'Matrícula cancelada com sucesso.'
        });
    } catch (err) {
        await conn.rollback();
        console.error('Erro ao cancelar matrícula:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao cancelar matrícula.' });
    } finally {
        conn.release();
    }
});

// POST /api/planos/matriculas/:id/trocar-plano - Upgrade ou Downgrade de plano (admin e recepcao)
router.post('/:id/trocar-plano', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const { id } = req.params;
        const { novo_plano_id, novo_valor_acordado, novo_dia_vencimento, forma_pagamento, debito_recorrente, motivo } = req.body;

        if (!novo_plano_id) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: 'O novo plano é obrigatório.' });
        }

        const payCheck = normalizePaymentMethod(forma_pagamento, { allowNull: true });
        if (!payCheck.valid) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: payCheck.error });
        }

        let novoDiaValidado;
        if (novo_dia_vencimento !== undefined && novo_dia_vencimento !== null && String(novo_dia_vencimento).trim() !== '') {
            const parsedNovoDia = parseDueDay(novo_dia_vencimento);
            if (!parsedNovoDia.valid) {
                await conn.rollback();
                return res.status(400).json({ success: false, error: parsedNovoDia.error });
            }
            novoDiaValidado = parsedNovoDia.value;
        }

        const result = await MatriculaService.switchEnrollmentPlan(conn, {
            matriculaId: id,
            novoPlanoId: novo_plano_id,
            novoValorAcordado: novo_valor_acordado,
            novoDiaVencimento: novoDiaValidado,
            formaPagamento: payCheck.value,
            debitoRecorrente: debito_recorrente !== undefined ? Boolean(debito_recorrente) : undefined,
            motivo
        });

        if (result.error) {
            await conn.rollback();
            return res.status(result.statusCode).json({ success: false, error: result.error });
        }

        await conn.commit();
        notifyMatriculaStatus(id, 'Plano Alterado', motivo ? String(motivo).trim() : 'Troca de plano realizada com sucesso.');
        res.json(result.data);
    } catch (err) {
        await conn.rollback();
        console.error('Erro na troca de plano:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao trocar plano.' });
    } finally {
        conn.release();
    }
});

module.exports = router;

