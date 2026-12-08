const express = require('express');
const router = express.Router();
const pool = require('../db/connection');
const asaasService = require('../services/asaasService');
const MatriculaService = require('../services/matriculaService');
const PaymentLogService = require('../services/paymentLogService');
const notificationConfigService = require('../services/notificationConfigService');
const paymentReconciliationService = require('../services/paymentReconciliationService');
const whatsappService = require('../services/whatsappService');
const { mapPeriodicidadeToAsaasCycle } = require('../services/domainRules');
const { authenticateToken, authorizeRoles } = require('../middlewares/auth');

// GET /api/faturas - Listagem geral de faturas com filtros (admin e recepcao)
router.get('/', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    try {
        const { status, mes, aluno_id, sync_asaas } = req.query;
        await MatriculaService.ensurePaymentSchema(pool);

        if (sync_asaas === '1') {
            try {
                await paymentReconciliationService.reconcilePendingFaturas({
                    alunoId: aluno_id || null,
                    mes: mes || null
                });
            } catch (syncErr) {
                console.warn('[Faturas] Falha não-bloqueante ao conciliar Asaas:', syncErr.message);
            }
        }

        let query = `
            SELECT 
                f.id,
                f.competencia,
                f.valor_original,
                f.valor_desconto,
                f.valor_pago,
                f.data_vencimento,
                f.data_pagamento,
                f.metodo_pagamento,
                f.status,
                f.asaas_payment_id,
                f.asaas_invoice_url,
                f.asaas_billing_type,
                f.asaas_status,
                f.observacoes,
                m.forma_pagamento_preferida,
                a.id AS aluno_id,
                a.nome_completo AS aluno_nome,
                a.telefone_whatsapp,
                p.nome AS plano_nome
            FROM faturas f
            JOIN alunos a ON a.id = f.aluno_id
            JOIN matriculas m ON m.id = f.matricula_id
            JOIN planos p ON p.id = m.plano_id
            WHERE 1=1
        `;

        const params = [];

        if (status && status !== 'todos') {
            query += ` AND f.status = ?`;
            params.push(status);
        }

        if (mes) {
            query += ` AND f.competencia = ?`;
            params.push(mes);
        }

        if (aluno_id) {
            query += ` AND f.aluno_id = ?`;
            params.push(aluno_id);
        }

        query += ` ORDER BY f.data_vencimento DESC LIMIT 100`;

        const [rawRows] = await pool.query(query, params);
        const rows = rawRows.map((r) => {
            const origin = paymentReconciliationService.classifyFaturaPaymentOrigin(r);
            return {
                ...r,
                origem_pagamento: origin.origem,
                origem_label: origin.label
            };
        });
        res.json({ success: true, count: rows.length, data: rows });
    } catch (err) {
        console.error('Erro ao listar faturas:', err);
        res.status(500).json({ success: false, error: 'Erro ao consultar faturas.' });
    }
});

// POST /api/faturas/sincronizar-asaas - Conciliação manual das faturas abertas contra o Gateway Asaas
router.post('/sincronizar-asaas', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    try {
        const stats = await paymentReconciliationService.reconcilePendingFaturas({
            mes: req.body?.mes || null,
            alunoId: req.body?.aluno_id || null
        });
        const totalMudancas = stats.atualizados_online + stats.ajustados_manual;
        res.json({
            success: true,
            ...stats,
            message: totalMudancas > 0
                ? `${totalMudancas} fatura(s) atualizada(s) com sucesso a partir do Gateway Asaas.`
                : 'Sincronização concluída. Nenhuma divergência encontrada no gateway.'
        });
    } catch (err) {
        console.error('Erro ao sincronizar faturas com Asaas:', err);
        res.status(500).json({ success: false, error: 'Erro ao sincronizar faturas com o gateway.' });
    }
});

// GET /api/faturas/resumo - Estatísticas consolidadas financeiras do mês/competência
router.get('/resumo', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    try {
        const { mes } = req.query;
        const comp = mes || new Date().toISOString().slice(0, 7);

        const [kpis] = await pool.query(`
            SELECT 
                COALESCE(SUM(valor_original), 0) AS total_previsto,
                COALESCE(SUM(CASE WHEN status = 'pago' THEN COALESCE(valor_pago, valor_original) ELSE 0 END), 0) AS total_recebido,
                COALESCE(SUM(CASE WHEN status = 'pendente' AND data_vencimento >= CURDATE() THEN valor_original ELSE 0 END), 0) AS total_pendente,
                COALESCE(SUM(CASE WHEN status = 'atrasado' OR (status = 'pendente' AND data_vencimento < CURDATE()) THEN valor_original ELSE 0 END), 0) AS total_atrasado,
                COUNT(*) AS total_faturas,
                SUM(CASE WHEN status = 'pago' THEN 1 ELSE 0 END) AS count_pagas,
                SUM(CASE WHEN status = 'pendente' AND data_vencimento >= CURDATE() THEN 1 ELSE 0 END) AS count_pendentes,
                SUM(CASE WHEN status = 'atrasado' OR (status = 'pendente' AND data_vencimento < CURDATE()) THEN 1 ELSE 0 END) AS count_atrasadas
            FROM faturas
            WHERE competencia = ? AND status != 'cancelado'
        `, [comp]);

        const resumo = kpis[0] || {};
        const taxaAdimplencia = resumo.total_faturas > 0
            ? Math.round((resumo.count_pagas / resumo.total_faturas) * 100)
            : 100;

        res.json({
            success: true,
            competencia: comp,
            data: {
                ...resumo,
                taxa_adimplencia: taxaAdimplencia
            }
        });
    } catch (err) {
        console.error('Erro ao obter resumo de faturas:', err);
        res.status(500).json({ success: false, error: 'Erro ao obter resumo financeiro.' });
    }
});

// POST /api/faturas - Criar fatura manual / avulsa para um aluno (admin e recepcao)
router.post('/', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    try {
        const { aluno_id, competencia, valor, data_vencimento, observacoes } = req.body;

        if (!aluno_id || !valor || !data_vencimento) {
            return res.status(400).json({
                success: false,
                error: 'Aluno, valor e data de vencimento são obrigatórios.'
            });
        }

        // Busca matrícula ativa do aluno
        const [mats] = await pool.query(
            'SELECT id FROM matriculas WHERE aluno_id = ? AND status = "ativa" ORDER BY id DESC LIMIT 1',
            [aluno_id]
        );

        let matriculaId = mats.length > 0 ? mats[0].id : null;

        // Se o aluno não tiver matrícula ativa, associa à última matrícula ou cria uma genérica
        if (!matriculaId) {
            const [lastMat] = await pool.query('SELECT id FROM matriculas WHERE aluno_id = ? ORDER BY id DESC LIMIT 1', [aluno_id]);
            matriculaId = lastMat.length > 0 ? lastMat[0].id : null;
        }

        if (!matriculaId) {
            return res.status(400).json({
                success: false,
                error: 'O aluno selecionado não possui nenhum contrato/matrícula cadastrada.'
            });
        }

        const comp = competencia || data_vencimento.slice(0, 7);

        const [result] = await pool.query(`
            INSERT INTO faturas (matricula_id, aluno_id, competencia, valor_original, data_vencimento, observacoes, status)
            VALUES (?, ?, ?, ?, ?, ?, 'pendente')
        `, [matriculaId, aluno_id, comp, parseFloat(valor), data_vencimento, observacoes ? observacoes.trim() : null]);

        res.status(201).json({
            success: true,
            message: 'Fatura lançada com sucesso!',
            faturaId: result.insertId
        });
    } catch (err) {
        console.error('Erro ao lançar fatura:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao emitir fatura.' });
    }
});

// PATCH /api/faturas/:id/pagar - Baixa / registro de pagamento (admin e recepcao)
router.patch('/:id/pagar', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    try {
        const { id } = req.params;
        const { metodo_pagamento = 'pix', valor_pago, observacoes } = req.body;

        const [faturas] = await pool.query(
            'SELECT id, aluno_id, status, valor_original, asaas_payment_id, asaas_status FROM faturas WHERE id = ?',
            [id]
        );
        if (faturas.length === 0) {
            return res.status(404).json({ success: false, error: 'Fatura não encontrada.' });
        }

        const fat = faturas[0];
        const wasPaid = fat.status === 'pago';
        const valor = valor_pago !== undefined ? parseFloat(valor_pago) : fat.valor_original;
        let settlement = { alreadyPaidOnline: false, asaasClosedInCash: false };

        if (fat.asaas_payment_id) {
            settlement = await paymentReconciliationService.notifyAsaasManualSettlement(fat.asaas_payment_id, {
                valor,
                context: {
                    alunoId: fat.aluno_id,
                    referenciaTipo: 'fatura',
                    referenciaId: fat.id,
                    origemRota: '/api/faturas/:id/pagar'
                }
            });
        }

        if (settlement.alreadyPaidOnline) {
            const metodoGateway = paymentReconciliationService.mapAsaasBillingTypeToMetodo(settlement.cobranca?.billingType);
            const valorGateway = settlement.cobranca?.value ? parseFloat(settlement.cobranca.value) : valor;
            const nextStatus = (String(settlement.cobranca?.status || '').toUpperCase() === 'CONFIRMED' && metodoGateway === 'cartao_credito')
                ? 'CONFIRMED'
                : 'RECEIVED';

            const [transitionRes] = await pool.query(`
                UPDATE faturas SET
                    status = 'pago',
                    data_pagamento = COALESCE(data_pagamento, NOW()),
                    metodo_pagamento = ?,
                    valor_pago = COALESCE(?, valor_original),
                    asaas_status = ?,
                    observacoes = COALESCE(?, observacoes)
                WHERE id = ? AND status != 'pago'
            `, [metodoGateway, !isNaN(valorGateway) ? valorGateway : valor, nextStatus, observacoes || null, id]);

            const transitionedToPaid = Number(transitionRes?.affectedRows || 0) > 0;
            if (!transitionedToPaid) {
                await pool.query(`
                    UPDATE faturas SET
                        asaas_status = ?,
                        observacoes = COALESCE(?, observacoes)
                    WHERE id = ?
                `, [nextStatus, observacoes || null, id]);
            }

            if (transitionedToPaid && fat.aluno_id) {
                const valorFmt = Number(valorGateway || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
                const metodoFmt = String(metodoGateway).toUpperCase();
                notificationConfigService.dispatchEvent('pagamento_mensalidade', {
                    alunoId: fat.aluno_id,
                    dedupeKey: `pagamento_mensalidade:fatura:${fat.id}`,
                    variables: { valor: valorFmt, metodo: metodoFmt },
                    detalhes: [
                        { label: 'Valor', value: valorFmt },
                        { label: 'Forma de Pagamento', value: metodoFmt }
                    ]
                });
            }

            return res.json({
                success: true,
                origem_pagamento: 'online',
                message: 'Esta fatura já constava como paga no gateway Asaas! Status sincronizado como Pago (Online).'
            });
        }

        const [manualRes] = await pool.query(`
            UPDATE faturas SET
                status = 'pago',
                data_pagamento = NOW(),
                metodo_pagamento = ?,
                valor_pago = ?,
                asaas_status = 'RECEIVED_MANUALLY',
                observacoes = COALESCE(?, observacoes)
            WHERE id = ? AND status != 'pago'
        `, [metodo_pagamento, valor, observacoes || null, id]);

        const manualTransitioned = Number(manualRes?.affectedRows || 0) > 0;
        if (!manualTransitioned) {
            return res.json({
                success: true,
                already_paid: true,
                message: 'Esta fatura já estava quitada.'
            });
        }

        if (fat.aluno_id) {
            const valorFmt = Number(valor || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
            const metodoFmt = String(metodo_pagamento).toUpperCase();
            notificationConfigService.dispatchEvent('pagamento_mensalidade', {
                alunoId: fat.aluno_id,
                dedupeKey: `pagamento_mensalidade:fatura:${fat.id}`,
                variables: { valor: valorFmt, metodo: metodoFmt },
                detalhes: [
                    { label: 'Valor', value: valorFmt },
                    { label: 'Forma de Pagamento', value: metodoFmt }
                ]
            });
        }

        res.json({
            success: true,
            origem_pagamento: 'manual',
            asaas_baixa_dinheiro: Boolean(settlement.asaasClosedInCash),
            message: 'Pagamento registrado com sucesso!'
        });
    } catch (err) {
        console.error('Erro ao registrar pagamento:', err);
        res.status(500).json({ success: false, error: 'Erro ao registrar pagamento.' });
    }
});

// DELETE /api/faturas/:id - Cancelar / estornar fatura pendente (admin)
router.delete('/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    try {
        const { id } = req.params;
        const [faturas] = await pool.query('SELECT id, aluno_id, status, asaas_payment_id FROM faturas WHERE id = ?', [id]);
        if (faturas.length === 0) {
            return res.status(404).json({ success: false, error: 'Fatura não encontrada.' });
        }

        if (faturas[0].status === 'pago') {
            return res.status(400).json({ success: false, error: 'Fatura já quitada não pode ser excluída diretamente. Cancele o recebimento primeiro.' });
        }

        if (faturas[0].asaas_payment_id && !String(faturas[0].asaas_payment_id).startsWith('pay_mock_')) {
            await asaasService.cancelarCobranca(faturas[0].asaas_payment_id, {
                alunoId: faturas[0].aluno_id,
                referenciaTipo: 'fatura',
                referenciaId: faturas[0].id,
                origemRota: '/api/faturas/:id'
            }).catch((err) => {
                console.warn(`[Faturas] Aviso ao cancelar cobrança Asaas ${faturas[0].asaas_payment_id}:`, err.message);
            });
        }

        await pool.query('DELETE FROM faturas WHERE id = ?', [id]);
        res.json({ success: true, message: 'Fatura cancelada e removida com sucesso!' });
    } catch (err) {
        console.error('Erro ao cancelar fatura:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao cancelar fatura.' });
    }
});

// POST /api/faturas/webhook-asaas - Webhook unificado de recebimento de pagamentos do Asaas
router.post('/webhook-asaas', async (req, res) => {
    try {
        if (!asaasService.isValidWebhookToken(req.headers['asaas-access-token'])) {
            return res.status(401).json({ success: false, error: 'Token de webhook inválido.' });
        }

        const { event, payment } = req.body;
        console.log(`[Webhook Asaas Faturas] Evento recebido: ${event} para cobrança ${payment?.id}`);

        const result = await paymentReconciliationService.processAsaasWebhookEvent({
            event,
            payment,
            origemRota: '/api/faturas/webhook-asaas'
        });

        res.status(200).json({ received: true, ...result });
    } catch (err) {
        console.error('[Webhook Asaas Faturas] Erro:', err.message);
        await PaymentLogService.recordFailure({
            operacao: 'webhook_fatura',
            paymentId: req.body?.payment?.id || null,
            httpStatus: 500,
            mensagemErro: err.message || 'Erro interno ao processar webhook',
            origemRota: '/api/faturas/webhook-asaas'
        });
        res.status(500).json({ error: 'Erro interno ao processar webhook' });
    }
});

// GET /api/faturas/logs-falhas - Lista falhas de pagamento registradas pelo gateway (admin e recepcao)
router.get('/logs-falhas', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    try {
        await PaymentLogService.ensurePaymentLogsTable();

        const { resolvido = '0', busca = '', limit = 100 } = req.query;
        const limitNum = Math.min(Math.max(parseInt(String(limit), 10) || 100, 1), 200);

        let query = `
            SELECT
                l.id, l.gateway, l.operacao, l.aluno_id, l.referencia_tipo, l.referencia_id,
                l.payment_id, l.http_status, l.codigo_erro, l.mensagem_erro, l.detalhes_json,
                l.origem_rota, l.resolvido, l.created_at,
                a.nome_completo AS aluno_nome,
                a.email AS aluno_email,
                a.cpf AS aluno_cpf
            FROM gateway_pagamento_logs l
            LEFT JOIN alunos a ON a.id = l.aluno_id
            WHERE 1=1
        `;
        const params = [];

        if (resolvido === '0' || resolvido === '1') {
            query += ' AND l.resolvido = ?';
            params.push(Number(resolvido));
        }

        if (busca && busca.trim()) {
            const term = `%${busca.trim()}%`;
            query += ' AND (a.nome_completo LIKE ? OR l.mensagem_erro LIKE ? OR l.codigo_erro LIKE ? OR l.operacao LIKE ?)';
            params.push(term, term, term, term);
        }

        query += ' ORDER BY l.created_at DESC, l.id DESC LIMIT ?';
        params.push(limitNum);

        const [rows] = await pool.query(query, params);

        const [counts] = await pool.query(`
            SELECT
                SUM(CASE WHEN resolvido = 0 THEN 1 ELSE 0 END) AS total_pendentes,
                SUM(CASE WHEN created_at >= DATE_SUB(NOW(), INTERVAL 24 HOUR) THEN 1 ELSE 0 END) AS total_24h
            FROM gateway_pagamento_logs
        `);

        res.json({
            success: true,
            data: rows,
            resumo: {
                total_pendentes: Number(counts[0]?.total_pendentes || 0),
                total_24h: Number(counts[0]?.total_24h || 0)
            }
        });
    } catch (err) {
        console.error('Erro ao listar logs de falha de pagamento:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao consultar logs de pagamento.' });
    }
});

// PATCH /api/faturas/logs-falhas/:id/resolver - Marca log de falha como resolvido/pendente
router.patch('/logs-falhas/:id/resolver', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    try {
        await PaymentLogService.ensurePaymentLogsTable();
        const { id } = req.params;
        const resolvido = req.body?.resolvido === false || req.body?.resolvido === 0 ? 0 : 1;

        const [result] = await pool.query(
            'UPDATE gateway_pagamento_logs SET resolvido = ? WHERE id = ?',
            [resolvido, id]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, error: 'Registro de log não encontrado.' });
        }

        res.json({ success: true, message: resolvido ? 'Log marcado como resolvido.' : 'Log reaberto como pendente.' });
    } catch (err) {
        console.error('Erro ao atualizar log de pagamento:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao atualizar log de pagamento.' });
    }
});

// POST /api/faturas/:id/link-cartao - Gera (ou reutiliza) link de pagamento no cartão (Asaas) e envia opcionalmente ao aluno (admin e recepcao)
router.post('/:id/link-cartao', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    try {
        const faturaId = parseInt(req.params.id, 10);
        if (!Number.isInteger(faturaId) || faturaId <= 0) {
            return res.status(400).json({ success: false, error: 'ID da fatura inválido.' });
        }

        const {
            enviar_whatsapp = false,
            mensagem_personalizada = null,
            renovar_link = false,
            debito_recorrente
        } = req.body || {};

        await MatriculaService.ensurePaymentSchema(pool);

        const [faturas] = await pool.query(`
            SELECT f.id, f.matricula_id, f.aluno_id, f.competencia, f.valor_original, f.data_vencimento, f.status,
                   f.asaas_customer_id, f.asaas_payment_id, f.asaas_invoice_url, f.asaas_billing_type, f.asaas_status,
                   m.debito_recorrente AS matricula_debito_recorrente, m.asaas_subscription_id,
                   a.nome_completo AS aluno_nome, a.email, a.cpf, a.telefone_whatsapp,
                   p.nome AS plano_nome, p.periodicidade_meses
            FROM faturas f
            JOIN alunos a ON a.id = f.aluno_id
            JOIN matriculas m ON m.id = f.matricula_id
            JOIN planos p ON p.id = m.plano_id
            WHERE f.id = ?
            LIMIT 1
        `, [faturaId]);

        if (faturas.length === 0) {
            return res.status(404).json({ success: false, error: 'Fatura não encontrada.' });
        }

        const fat = faturas[0];
        if (fat.status === 'pago') {
            return res.status(400).json({ success: false, error: 'Esta fatura já foi paga.' });
        }
        if (fat.status === 'cancelado') {
            return res.status(400).json({ success: false, error: 'Esta fatura está cancelada.' });
        }

        const cleanCpf = asaasService.cleanDigits(fat.cpf);
        if (asaasService.isConfigured() && cleanCpf.length !== 11 && cleanCpf.length !== 14) {
            return res.status(400).json({
                success: false,
                error: 'O aluno precisa ter um CPF válido cadastrado para gerar o link de pagamento no cartão pelo Asaas.'
            });
        }

        const asaasContext = {
            alunoId: fat.aluno_id,
            referenciaTipo: 'fatura',
            referenciaId: fat.id,
            origemRota: '/api/faturas/:id/link-cartao'
        };

        let dueDate = fat.data_vencimento ? new Date(fat.data_vencimento).toISOString().split('T')[0] : null;
        const hojeIso = new Date().toISOString().split('T')[0];
        if (!dueDate || dueDate < hojeIso) {
            const prox = new Date();
            prox.setDate(prox.getDate() + 2);
            dueDate = prox.toISOString().split('T')[0];
        }

        const usarDebitoRecorrente = debito_recorrente !== undefined
            ? Boolean(debito_recorrente)
            : Boolean(fat.matricula_debito_recorrente);

        let paymentId = fat.asaas_payment_id || null;
        let invoiceUrl = fat.asaas_invoice_url || null;
        let asaasStatus = fat.asaas_status || 'PENDING';
        let subscriptionId = fat.asaas_subscription_id || null;
        let isMock = paymentId ? String(paymentId).startsWith('pay_mock_') : false;

        const modeMatches = usarDebitoRecorrente
            ? Boolean(subscriptionId)
            : !subscriptionId;

        const canReuseCardLink = (
            !renovar_link &&
            modeMatches &&
            paymentId &&
            invoiceUrl &&
            String(fat.asaas_billing_type || '').toUpperCase() === 'CREDIT_CARD'
        );

        if (!canReuseCardLink) {
            if (paymentId) {
                await asaasService.cancelarCobranca(paymentId, asaasContext).catch(() => {});
            }
            if (subscriptionId) {
                await asaasService.cancelarAssinatura(subscriptionId, asaasContext).catch(() => {});
                subscriptionId = null;
            }

            const customer = await asaasService.criarOuBuscarCliente({
                nome: fat.aluno_nome,
                email: fat.email,
                cpfCnpj: fat.cpf,
                telefone: fat.telefone_whatsapp,
                alunoId: fat.aluno_id,
                context: asaasContext
            });

            if (usarDebitoRecorrente) {
                const sub = await asaasService.criarAssinaturaRecorrente({
                    customerId: customer.id,
                    valor: Number(fat.valor_original),
                    nextDueDate: dueDate,
                    cycle: mapPeriodicidadeToAsaasCycle(fat.periodicidade_meses),
                    descricao: `Assinatura ${fat.plano_nome} - ${fat.competencia} (PRO COMBATE)`,
                    externalReference: `matricula_${fat.matricula_id}_aluno_${fat.aluno_id}`,
                    context: asaasContext
                });

                subscriptionId = sub.id;
                paymentId = sub.firstPayment?.id || sub.id;
                invoiceUrl = sub.firstPayment?.invoiceUrl || sub.invoiceUrl || null;
                asaasStatus = sub.firstPayment?.status || 'PENDING';
                isMock = Boolean(sub.is_mock);

                await pool.query(
                    `UPDATE matriculas SET forma_pagamento_preferida = 'cartao_credito', debito_recorrente = 1, asaas_subscription_id = ? WHERE id = ?`,
                    [subscriptionId, fat.matricula_id]
                );
            } else {
                const cobranca = await asaasService.criarCobranca({
                    customerId: customer.id,
                    valor: Number(fat.valor_original),
                    vencimento: dueDate,
                    descricao: `Mensalidade ${fat.competencia} - ${fat.plano_nome} (PRO COMBATE)`,
                    externalReference: `fatura_${fat.id}_aluno_${fat.aluno_id}`,
                    billingType: 'CREDIT_CARD',
                    context: asaasContext
                });

                paymentId = cobranca.id;
                invoiceUrl = cobranca.invoiceUrl;
                asaasStatus = cobranca.status || 'PENDING';
                isMock = Boolean(cobranca.is_mock);

                await pool.query(
                    `UPDATE matriculas SET debito_recorrente = 0, asaas_subscription_id = NULL WHERE id = ?`,
                    [fat.matricula_id]
                );
            }

            await pool.query(`
                UPDATE faturas SET
                    asaas_customer_id = ?,
                    asaas_payment_id = ?,
                    asaas_invoice_url = ?,
                    asaas_billing_type = 'CREDIT_CARD',
                    asaas_status = ?,
                    asaas_pix_qrcode = NULL,
                    asaas_pix_copia_cola = NULL
                WHERE id = ?
            `, [customer.id, paymentId, invoiceUrl, asaasStatus, fat.id]);
        }

        const rawCustomMsg = typeof mensagem_personalizada === 'string' ? mensagem_personalizada.trim().slice(0, 1500) : '';
        const mensagemFinal = rawCustomMsg
            ? (rawCustomMsg.includes(invoiceUrl) ? rawCustomMsg : `${rawCustomMsg}\n\n${invoiceUrl}`)
            : asaasService.buildWhatsAppPaymentLinkMessage({
                alunoNome: fat.aluno_nome,
                planoNome: fat.plano_nome,
                competencia: fat.competencia,
                valor: Number(fat.valor_original),
                dataVencimento: dueDate,
                invoiceUrl,
                debitoRecorrente: usarDebitoRecorrente
            });

        const whatsappUrl = asaasService.buildWhatsAppShareUrl(fat.telefone_whatsapp, mensagemFinal);

        let whatsappEnviado = false;
        let whatsappErro = null;

        if (enviar_whatsapp === true || enviar_whatsapp === 'true' || enviar_whatsapp === 1) {
            if (!fat.telefone_whatsapp || !String(fat.telefone_whatsapp).trim()) {
                whatsappErro = 'O aluno não possui WhatsApp cadastrado.';
            } else {
                try {
                    const waRes = await whatsappService.sendTextMessage(
                        fat.telefone_whatsapp,
                        mensagemFinal,
                        'link_pagamento_cartao',
                        { simulateTyping: true }
                    );
                    if (waRes && waRes.success === false) {
                        whatsappErro = waRes.error || 'Falha ao enviar mensagem pelo WhatsApp.';
                    } else {
                        whatsappEnviado = true;
                    }
                } catch (waErr) {
                    whatsappErro = waErr?.message || 'Não foi possível enviar o link pelo WhatsApp conectado.';
                }
            }
        }

        res.json({
            success: true,
            message: whatsappEnviado
                ? 'Link de pagamento no cartão gerado e enviado ao WhatsApp do aluno!'
                : 'Link de pagamento no cartão gerado com sucesso!',
            data: {
                fatura_id: fat.id,
                aluno_id: fat.aluno_id,
                aluno_nome: fat.aluno_nome,
                telefone_whatsapp: fat.telefone_whatsapp || null,
                plano_nome: fat.plano_nome,
                competencia: fat.competencia,
                valor: Number(fat.valor_original),
                data_vencimento: dueDate,
                asaas_payment_id: paymentId,
                asaas_invoice_url: invoiceUrl,
                asaas_billing_type: 'CREDIT_CARD',
                asaas_status: asaasStatus,
                debito_recorrente: usarDebitoRecorrente,
                asaas_subscription_id: subscriptionId || null,
                mensagem_whatsapp: mensagemFinal,
                whatsapp_url: whatsappUrl,
                whatsapp_enviado: whatsappEnviado,
                whatsapp_erro: whatsappErro,
                is_mock: isMock
            }
        });
    } catch (err) {
        console.error('Erro ao gerar link de cartão para fatura:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao gerar link de pagamento no cartão.' });
    }
});

// POST /api/faturas/:id/pagar-cartao - Processa cobrança direta no cartão via Asaas (avulsa ou recorrente) pela equipe (admin e recepcao)
router.post('/:id/pagar-cartao', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    try {
        const faturaId = parseInt(req.params.id, 10);
        if (!Number.isInteger(faturaId) || faturaId <= 0) {
            return res.status(400).json({ success: false, error: 'ID da fatura inválido.' });
        }

        const {
            numero_cartao,
            nome_impresso,
            mes_validade,
            ano_validade,
            cvv,
            cpf_titular,
            cep_titular,
            numero_endereco,
            telefone_titular,
            debito_recorrente
        } = req.body || {};

        if (!numero_cartao || !nome_impresso || !mes_validade || !ano_validade || !cvv) {
            return res.status(400).json({
                success: false,
                error: 'Informe todos os dados do cartão de crédito (número, nome impresso, validade e CVV).'
            });
        }

        const cleanCardDigits = asaasService.cleanDigits(numero_cartao);
        const cleanCvv = asaasService.cleanDigits(cvv);
        const expMonthNum = parseInt(String(mes_validade).trim(), 10);
        let expYearStr = asaasService.cleanDigits(ano_validade);
        if (expYearStr.length === 2) expYearStr = `20${expYearStr}`;

        if (cleanCardDigits.length < 13 || cleanCardDigits.length > 19) {
            return res.status(400).json({ success: false, error: 'Número do cartão de crédito inválido.' });
        }
        if (!Number.isInteger(expMonthNum) || expMonthNum < 1 || expMonthNum > 12) {
            return res.status(400).json({ success: false, error: 'Mês de validade do cartão inválido (01 a 12).' });
        }
        if (expYearStr.length !== 4) {
            return res.status(400).json({ success: false, error: 'Ano de validade do cartão inválido (4 dígitos).' });
        }
        if (cleanCvv.length < 3 || cleanCvv.length > 4) {
            return res.status(400).json({ success: false, error: 'Código de segurança (CVV) inválido.' });
        }

        await MatriculaService.ensurePaymentSchema(pool);

        const [faturas] = await pool.query(`
            SELECT f.id, f.matricula_id, f.aluno_id, f.valor_original, f.status,
                   f.asaas_payment_id, f.asaas_customer_id, f.competencia,
                   m.debito_recorrente AS matricula_debito_recorrente, m.asaas_subscription_id,
                   a.nome_completo, a.email, a.cpf, a.telefone_whatsapp,
                   p.nome AS plano_nome, p.periodicidade_meses
            FROM faturas f
            JOIN alunos a ON f.aluno_id = a.id
            LEFT JOIN matriculas m ON f.matricula_id = m.id
            LEFT JOIN planos p ON m.plano_id = p.id
            WHERE f.id = ?
            LIMIT 1
        `, [faturaId]);

        if (faturas.length === 0) {
            return res.status(404).json({ success: false, error: 'Fatura não encontrada.' });
        }

        const fat = faturas[0];
        if (fat.status === 'pago') {
            return res.status(400).json({ success: false, error: 'Esta fatura já se encontra quitada.' });
        }
        if (fat.status === 'cancelado') {
            return res.status(400).json({ success: false, error: 'Esta fatura está cancelada.' });
        }

        const holderCpfDigits = asaasService.cleanDigits(cpf_titular || fat.cpf);
        if (asaasService.isConfigured() && holderCpfDigits.length !== 11 && holderCpfDigits.length !== 14) {
            return res.status(400).json({
                success: false,
                error: 'Informe o CPF válido do titular do cartão ou cadastre o CPF do aluno antes de cobrar no Asaas.'
            });
        }

        const asaasContext = {
            alunoId: fat.aluno_id,
            referenciaTipo: 'fatura',
            referenciaId: fat.id,
            origemRota: '/api/faturas/:id/pagar-cartao'
        };

        let customerId = fat.asaas_customer_id;
        if (!customerId) {
            const customer = await asaasService.criarOuBuscarCliente({
                nome: fat.nome_completo,
                email: fat.email,
                cpfCnpj: fat.cpf || holderCpfDigits,
                telefone: fat.telefone_whatsapp,
                alunoId: fat.aluno_id,
                context: asaasContext
            });
            customerId = customer.id;
        }

        const ativarRecorrente = debito_recorrente !== undefined
            ? Boolean(debito_recorrente)
            : Boolean(fat.matricula_debito_recorrente);

        const cardInput = {
            holderName: String(nome_impresso).trim(),
            number: cleanCardDigits,
            expiryMonth: String(expMonthNum).padStart(2, '0'),
            expiryYear: expYearStr,
            ccv: cleanCvv
        };
        const holderInfoInput = {
            name: String(nome_impresso).trim(),
            email: fat.email,
            cpfCnpj: holderCpfDigits || fat.cpf,
            postalCode: cep_titular || '01001000',
            addressNumber: numero_endereco || 'S/N',
            phone: telefone_titular || fat.telefone_whatsapp
        };

        let cobranca = null;
        let subscriptionId = fat.asaas_subscription_id || null;

        if (ativarRecorrente && fat.matricula_id) {
            if (fat.asaas_payment_id) {
                await asaasService.cancelarCobranca(fat.asaas_payment_id, asaasContext).catch(() => {});
            }
            if (subscriptionId) {
                await asaasService.cancelarAssinatura(subscriptionId, asaasContext).catch(() => {});
            }

            const sub = await asaasService.criarAssinaturaRecorrente({
                customerId,
                valor: Number(fat.valor_original),
                nextDueDate: new Date().toISOString().split('T')[0],
                cycle: mapPeriodicidadeToAsaasCycle(fat.periodicidade_meses),
                descricao: `Assinatura ${fat.plano_nome || 'PRO COMBATE'} - Mensalidade ${fat.competencia || ''}`.trim(),
                externalReference: `matricula_${fat.matricula_id}_aluno_${fat.aluno_id}`,
                creditCard: cardInput,
                creditCardHolderInfo: holderInfoInput,
                remoteIp: req.ip,
                context: asaasContext
            });

            subscriptionId = sub.id;
            cobranca = {
                id: sub.firstPayment?.id || sub.id,
                creditCard: sub.creditCard || sub.firstPayment?.creditCard || null
            };

            await pool.query(
                `UPDATE matriculas SET forma_pagamento_preferida = 'cartao_credito', debito_recorrente = 1, asaas_subscription_id = ? WHERE id = ?`,
                [subscriptionId, fat.matricula_id]
            );
        } else {
            cobranca = await asaasService.pagarComCartao({
                paymentId: fat.asaas_payment_id,
                customerId,
                valor: Number(fat.valor_original),
                descricao: `Mensalidade ${fat.competencia || ''} - ${fat.plano_nome || 'PRO COMBATE'}`,
                externalReference: `fatura_${fat.id}_aluno_${fat.aluno_id}`,
                creditCard: cardInput,
                creditCardHolderInfo: holderInfoInput,
                remoteIp: req.ip,
                context: asaasContext
            });

            if (fat.matricula_id && debito_recorrente === false) {
                await pool.query(
                    `UPDATE matriculas SET debito_recorrente = 0 WHERE id = ?`,
                    [fat.matricula_id]
                );
            }
        }

        const cardBrand = cobranca.creditCard?.creditCardBrand || asaasService.detectCardBrand(cleanCardDigits);
        const last4 = cobranca.creditCard?.creditCardNumber || cleanCardDigits.slice(-4);

        const [transitionRes] = await pool.query(`
            UPDATE faturas SET
                status = 'pago',
                data_pagamento = COALESCE(data_pagamento, NOW()),
                metodo_pagamento = 'cartao_credito',
                valor_pago = valor_original,
                asaas_customer_id = COALESCE(asaas_customer_id, ?),
                asaas_payment_id = ?,
                asaas_billing_type = 'CREDIT_CARD',
                asaas_status = 'CONFIRMED',
                asaas_pix_qrcode = NULL,
                asaas_pix_copia_cola = NULL
            WHERE id = ? AND status != 'pago'
        `, [
            customerId,
            cobranca.id || fat.asaas_payment_id,
            fat.id
        ]);

        const transitionedToPaid = Number(transitionRes?.affectedRows || 0) > 0;
        if (!transitionedToPaid) {
            await pool.query(`
                UPDATE faturas SET
                    asaas_customer_id = COALESCE(asaas_customer_id, ?),
                    asaas_payment_id = COALESCE(asaas_payment_id, ?),
                    asaas_billing_type = 'CREDIT_CARD',
                    asaas_status = 'CONFIRMED'
                WHERE id = ?
            `, [customerId, cobranca.id || fat.asaas_payment_id, fat.id]);
        }

        if (transitionedToPaid && fat.aluno_id) {
            const valorFmt = Number(fat.valor_original || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
            notificationConfigService.dispatchEvent('pagamento_mensalidade', {
                alunoId: fat.aluno_id,
                dedupeKey: `pagamento_mensalidade:fatura:${fat.id}`,
                variables: { valor: valorFmt, metodo: `Cartão (${cardBrand} final ${last4})${ativarRecorrente ? ' - Recorrente' : ''}` },
                detalhes: [
                    { label: 'Valor', value: valorFmt },
                    { label: 'Forma de Pagamento', value: `Cartão (${cardBrand} •••• ${last4})${ativarRecorrente ? ' • Débito Recorrente' : ''}` }
                ]
            });
        }

        return res.json({
            success: true,
            pago: true,
            origem_pagamento: 'online',
            debito_recorrente: Boolean(ativarRecorrente),
            asaas_subscription_id: subscriptionId || null,
            message: ativarRecorrente
                ? 'Pagamento aprovado no Asaas e Débito Recorrente mensal ativado!'
                : 'Pagamento aprovado com sucesso no cartão via Asaas!',
            detalhes: {
                fatura_id: fat.id,
                bandeira: cardBrand,
                ultimos4: last4,
                valor: Number(fat.valor_original),
                debito_recorrente: Boolean(ativarRecorrente),
                asaas_subscription_id: subscriptionId || null,
                data_pagamento: new Date().toISOString()
            }
        });
    } catch (err) {
        console.error('Erro ao cobrar cartão na fatura:', err.message);
        if (err.isAsaasError || err.asaasStatus || err.asaasOperation || err.status === 400 || err.statusCode === 400) {
            return res.status(400).json({
                success: false,
                error: err.userMessage || err.message || 'Pagamento recusado pela operadora do cartão.'
            });
        }
        return res.status(500).json({
            success: false,
            error: 'Erro interno ao processar pagamento com cartão no Asaas.'
        });
    }
});

// PATCH /api/faturas/:id/reabrir - Desfaz baixa manual e reabre fatura para cobrança (admin)
router.patch('/:id/reabrir', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    try {
        const faturaId = parseInt(req.params.id, 10);
        if (!Number.isInteger(faturaId) || faturaId <= 0) {
            return res.status(400).json({ success: false, error: 'ID da fatura inválido.' });
        }

        await MatriculaService.ensurePaymentSchema(pool);

        const [faturas] = await pool.query(
            'SELECT id, status, data_vencimento, asaas_payment_id, asaas_status FROM faturas WHERE id = ? LIMIT 1',
            [faturaId]
        );
        if (faturas.length === 0) {
            return res.status(404).json({ success: false, error: 'Fatura não encontrada.' });
        }

        const fat = faturas[0];
        if (fat.status !== 'pago') {
            return res.status(400).json({ success: false, error: 'Apenas faturas quitadas podem ser reabertas.' });
        }

        const isOnlineAsaas = Boolean(fat.asaas_payment_id) && ['RECEIVED', 'CONFIRMED'].includes(String(fat.asaas_status || '').toUpperCase());
        if (isOnlineAsaas) {
            return res.status(400).json({
                success: false,
                error: 'Fatura quitada online pelo gateway Asaas não pode ser reaberta manualmente.'
            });
        }

        const hojeIso = new Date().toISOString().split('T')[0];
        const vencIso = fat.data_vencimento ? new Date(fat.data_vencimento).toISOString().split('T')[0] : null;
        const nextStatus = vencIso && vencIso < hojeIso ? 'atrasado' : 'pendente';

        await pool.query(`
            UPDATE faturas SET
                status = ?,
                data_pagamento = NULL,
                valor_pago = NULL,
                metodo_pagamento = NULL,
                asaas_status = CASE WHEN asaas_status = 'RECEIVED_MANUALLY' THEN NULL ELSE asaas_status END
            WHERE id = ?
        `, [nextStatus, faturaId]);

        notificationConfigService.clearDedupeKey(`pagamento_mensalidade:fatura:${faturaId}`);

        return res.json({
            success: true,
            status: nextStatus,
            message: 'Baixa manual desfeita! Fatura reaberta para nova cobrança.'
        });
    } catch (err) {
        console.error('Erro ao reabrir fatura:', err.message);
        return res.status(500).json({ success: false, error: 'Erro interno ao reabrir fatura.' });
    }
});

// DELETE /api/faturas/logs-falhas/limpar-resolvidos - Remove logs já resolvidos (admin)
router.delete('/logs-falhas/limpar-resolvidos', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    try {
        await PaymentLogService.ensurePaymentLogsTable();
        const [result] = await pool.query('DELETE FROM gateway_pagamento_logs WHERE resolvido = 1');
        res.json({
            success: true,
            removed: result.affectedRows || 0,
            message: `${result.affectedRows || 0} log(s) resolvido(s) removido(s).`
        });
    } catch (err) {
        console.error('Erro ao limpar logs de pagamento:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao limpar logs de pagamento.' });
    }
});

module.exports = router;
