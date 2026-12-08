const {
    classifyPlanTransition,
    normalizeDueDay,
    computeNextDueDate,
    calculateCompetenceInvoiceAmount,
    normalizePaymentMethod
} = require('./domainRules');
const asaasService = require('./asaasService');

let paymentSchemaEnsured = false;

/**
 * Serviço de Domínio para Gestão de Matrículas (Contratos) e Geração de Faturas Vinculadas.
 * Centraliza a lógica transacional que antes estava duplicada entre alunos.js e planos.js.
 */
const MatriculaService = {
    /**
     * Garante idempotentemente colunas de forma de pagamento, débito recorrente e assinatura Asaas
     * em bancos que ainda não tenham rodado a migração completa.
     */
    async ensurePaymentSchema(connOrPool) {
        if (paymentSchemaEnsured || !connOrPool || typeof connOrPool.query !== 'function') {
            return;
        }
        try {
            const [matCols] = await connOrPool.query(
                `SELECT COLUMN_NAME
                 FROM INFORMATION_SCHEMA.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'matriculas'
                   AND COLUMN_NAME IN ('forma_pagamento_preferida', 'debito_recorrente', 'asaas_subscription_id')`
            );
            const matSet = new Set(Array.isArray(matCols) ? matCols.map(c => c.COLUMN_NAME) : []);
            if (!matSet.has('forma_pagamento_preferida')) {
                await connOrPool.query(
                    `ALTER TABLE matriculas ADD COLUMN forma_pagamento_preferida VARCHAR(30) NULL DEFAULT 'pix' AFTER desconto_motivo`
                ).catch(() => {});
            }
            if (!matSet.has('debito_recorrente')) {
                await connOrPool.query(
                    `ALTER TABLE matriculas ADD COLUMN debito_recorrente TINYINT(1) NOT NULL DEFAULT 0 AFTER forma_pagamento_preferida`
                ).catch(() => {});
            }
            if (!matSet.has('asaas_subscription_id')) {
                await connOrPool.query(
                    `ALTER TABLE matriculas ADD COLUMN asaas_subscription_id VARCHAR(80) NULL AFTER debito_recorrente`
                ).catch(() => {});
            }

            const [fatCols] = await connOrPool.query(
                `SELECT COLUMN_NAME
                 FROM INFORMATION_SCHEMA.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'faturas' AND COLUMN_NAME = 'asaas_billing_type'`
            );
            if (Array.isArray(fatCols) && fatCols.length === 0) {
                await connOrPool.query(
                    `ALTER TABLE faturas ADD COLUMN asaas_billing_type VARCHAR(30) NULL DEFAULT 'PIX' AFTER asaas_pix_copia_cola`
                ).catch(() => {});
            }
            paymentSchemaEnsured = true;
        } catch {
            // Silencioso em ambientes com pool/conn mockado em testes
        }
    },

    /**
     * Garante a existência de uma fatura para a competência atual (evitando duplicidade)
     */
    async ensureCurrentMonthInvoice(conn, { matriculaId, alunoId, valor, diaVencimento, dueDateMode = 'keep_current_month' }) {
        const diaNormalizado = normalizeDueDay(diaVencimento);
        const { competencia, dataVencimento } = computeNextDueDate(diaNormalizado, new Date(), dueDateMode);

        const [fatExist] = await conn.query(
            `SELECT id, matricula_id, status, valor_original, valor_pago
             FROM faturas
             WHERE aluno_id = ? AND competencia = ? AND status != 'cancelado'`,
            [alunoId, competencia]
        );

        const decision = calculateCompetenceInvoiceAmount(valor, fatExist);
        if (decision.shouldCreate && decision.amount > 0) {
            const [ins] = await conn.query(`
                INSERT INTO faturas (matricula_id, aluno_id, competencia, valor_original, data_vencimento, status, observacoes)
                VALUES (?, ?, ?, ?, ?, 'pendente', ?)
            `, [matriculaId, alunoId, competencia, decision.amount, dataVencimento, decision.observacoes || null]);
            return { created: true, faturaId: ins?.insertId || null };
        }
        return { created: false, faturaId: fatExist[0]?.id || null };
    },

    /**
     * Cria uma nova matrícula ativa para o aluno (encerrando eventual matrícula ativa anterior)
     * e gera a fatura inicial da competência vigente.
     */
    async createEnrollmentWithInvoice(conn, options) {
        await this.ensurePaymentSchema(conn);
        const {
            alunoId,
            planoId,
            diaVencimento,
            valorAcordado,
            descontoMotivo,
            formaPagamento,
            debitoRecorrente = false,
            dueDateMode = 'keep_current_month'
        } = options;

        const payCheck = normalizePaymentMethod(formaPagamento, { defaultMethod: 'pix' });
        const formaFinal = payCheck.valid ? payCheck.value : 'pix';
        const debitoRecFlag = (formaFinal === 'cartao_credito' && Boolean(debitoRecorrente)) ? 1 : 0;

        // Se já tiver matrícula ativa, encerra a anterior, cancela eventual assinatura recorrente e faturas em aberto
        const [activeMats] = await conn.query(
            `SELECT id, asaas_subscription_id FROM matriculas WHERE aluno_id = ? AND status = 'ativa'`,
            [alunoId]
        );

        if (activeMats.length > 0) {
            const activeIds = activeMats.map(m => m.id);
            for (const m of activeMats) {
                if (m.asaas_subscription_id) {
                    await asaasService.cancelarAssinatura(m.asaas_subscription_id).catch(() => {});
                }
            }
            await conn.query(
                `UPDATE matriculas SET
                    status = 'cancelada',
                    data_fim = CURDATE(),
                    debito_recorrente = 0,
                    asaas_subscription_id = NULL,
                    motivo_cancelamento_trancamento = COALESCE(motivo_cancelamento_trancamento, 'Substituída por nova matrícula')
                 WHERE aluno_id = ? AND status = 'ativa'`,
                [alunoId]
            );
            await conn.query(
                `UPDATE faturas SET
                    status = 'cancelado',
                    observacoes = CONCAT(COALESCE(observacoes, ''), ' [Cancelada por substituição de contrato em ', DATE_FORMAT(NOW(), '%d/%m/%Y'), ']')
                 WHERE matricula_id IN (?) AND status IN ('pendente', 'atrasado')`,
                [activeIds]
            );
        }

        // Garante que o aluno volte a ficar ativo ao contratar um novo plano (ex: após cancelamento anterior)
        await conn.query(`UPDATE alunos SET status = 'ativo' WHERE id = ?`, [alunoId]);

        let valorFinal = valorAcordado !== null && valorAcordado !== undefined && Number(valorAcordado) > 0
            ? Number(valorAcordado)
            : null;

        if (valorFinal === null) {
            const [planos] = await conn.query('SELECT valor_mensal FROM planos WHERE id = ?', [planoId]);
            valorFinal = planos.length > 0 ? Number(planos[0].valor_mensal) : 0;
        }

        const diaVenc = normalizeDueDay(diaVencimento);

        const [matResult] = await conn.query(`
            INSERT INTO matriculas (aluno_id, plano_id, data_inicio, dia_vencimento, valor_acordado, desconto_motivo, forma_pagamento_preferida, debito_recorrente, status)
            VALUES (?, ?, CURDATE(), ?, ?, ?, ?, ?, 'ativa')
        `, [alunoId, planoId, diaVenc, valorFinal, descontoMotivo || null, formaFinal, debitoRecFlag]);

        const matriculaId = matResult.insertId;

        const invResult = await this.ensureCurrentMonthInvoice(conn, {
            matriculaId,
            alunoId,
            valor: valorFinal,
            diaVencimento: diaVenc,
            dueDateMode
        });

        // Inicializa automaticamente a primeira faixa/graduação e lista de requisitos nas modalidades do plano
        await this.ensureStudentModalityGraduations(conn, alunoId, planoId);

        return {
            matriculaId,
            valorFinal,
            faturaId: invResult?.faturaId || null,
            formaPagamento: formaFinal,
            debitoRecorrente: debitoRecFlag === 1
        };
    },

    /**
     * Identifica as modalidades do plano matriculado, verifica se possuem graduações cadastradas
     * e insere automaticamente o aluno na primeira faixa com sua lista de especificações técnicas inicializada.
     */
    async ensureStudentModalityGraduations(conn, alunoId, planoId) {
        if (!alunoId || !planoId) return [];

        // 1. Busca todas as modalidades vinculadas ao plano
        const [modRows] = await conn.query(
            'SELECT modalidade_id FROM planos_modalidades WHERE plano_id = ?',
            [planoId]
        );

        const graduacoesInseridas = [];

        for (const { modalidade_id } of modRows) {
            // 2. Verifica se o aluno já possui graduação registrada nesta modalidade
            const [gradExist] = await conn.query(
                'SELECT id FROM aluno_graduacoes WHERE aluno_id = ? AND modalidade_id = ?',
                [alunoId, modalidade_id]
            );

            if (gradExist.length === 0) {
                // 3. Busca a primeira graduação / nível da modalidade (menor ordem hierárquica)
                const [primeiraFaixaRows] = await conn.query(`
                    SELECT id, nome, ordem_hierarquica, requisitos_lista_json, total_itens, porcentagem_minima
                    FROM graduacoes_niveis
                    WHERE modalidade_id = ?
                    ORDER BY ordem_hierarquica ASC
                    LIMIT 1
                `, [modalidade_id]);

                if (primeiraFaixaRows.length > 0) {
                    const primeiraFaixa = primeiraFaixaRows[0];

                    // Insere o aluno na primeira faixa como atual
                    await conn.query(`
                        INSERT INTO aluno_graduacoes (aluno_id, modalidade_id, graduacao_nivel_id, data_graduacao, atual)
                        VALUES (?, ?, ?, CURDATE(), 1)
                    `, [alunoId, modalidade_id, primeiraFaixa.id]);

                    // Inicializa a avaliação da primeira graduação com os tópicos/especificações
                    let reqList = [];
                    try {
                        if (primeiraFaixa.requisitos_lista_json) {
                            reqList = typeof primeiraFaixa.requisitos_lista_json === 'string'
                                ? JSON.parse(primeiraFaixa.requisitos_lista_json)
                                : primeiraFaixa.requisitos_lista_json;
                        }
                    } catch { }
                    if (!Array.isArray(reqList) || reqList.length === 0) {
                        reqList = ['Base e postura', 'Fundamentos técnicos', 'Aplicação prática', 'Defesa e bloqueio', 'Conduta marcial'];
                    }
                    const itensAvaliacao = reqList.map(item => ({ item: String(item).trim(), nota: 0 }));
                    const totalPossivel = itensAvaliacao.length * 5;

                    await conn.query(`
                        INSERT INTO aluno_avaliacoes_graduacao (
                            aluno_id, modalidade_id, graduacao_nivel_id, itens_avaliados_json, total_pontos_obtidos, total_pontos_possiveis, percentual_obtido, apto
                        ) VALUES (?, ?, ?, ?, 0, ?, 0.00, 0)
                        ON DUPLICATE KEY UPDATE graduacao_nivel_id = VALUES(graduacao_nivel_id)
                    `, [alunoId, modalidade_id, primeiraFaixa.id, JSON.stringify(itensAvaliacao), totalPossivel]);

                    graduacoesInseridas.push({
                        modalidadeId: modalidade_id,
                        graduacaoNivelId: primeiraFaixa.id,
                        graduacaoNome: primeiraFaixa.nome
                    });
                }
            }
        }

        return graduacoesInseridas;
    },

    /**
     * Tranca temporariamente uma matrícula ativa e suspende o acesso do aluno
     */
    async lockEnrollment(conn, options) {
        const {
            matriculaId,
            motivo,
            dataRetornoPrevista,
            cancelarFaturasAbertas = true
        } = options;

        const [mats] = await conn.query('SELECT id, aluno_id, status, asaas_subscription_id FROM matriculas WHERE id = ?', [matriculaId]);
        if (mats.length === 0) {
            return { error: 'Matrícula não encontrada.', statusCode: 404 };
        }

        const mat = mats[0];
        if (mat.status === 'trancada') {
            return { error: 'Esta matrícula já se encontra trancada.', statusCode: 400 };
        }

        if (mat.asaas_subscription_id) {
            await asaasService.cancelarAssinatura(mat.asaas_subscription_id).catch(() => {});
        }

        await conn.query(`
            UPDATE matriculas SET
                status = 'trancada',
                data_fim = CURDATE(),
                debito_recorrente = 0,
                asaas_subscription_id = NULL,
                motivo_cancelamento_trancamento = ?,
                data_retorno_prevista = ?
            WHERE id = ?
        `, [String(motivo).trim(), dataRetornoPrevista || null, matriculaId]);

        await conn.query(`UPDATE alunos SET status = 'trancado' WHERE id = ?`, [mat.aluno_id]);

        if (cancelarFaturasAbertas) {
            await conn.query(`
                UPDATE faturas SET
                    status = 'cancelado',
                    observacoes = CONCAT(COALESCE(observacoes, ''), ' [Cancelada por trancamento de matrícula em ', DATE_FORMAT(NOW(), '%d/%m/%Y'), ']')
                WHERE matricula_id = ? AND status = 'pendente' AND data_vencimento >= CURDATE()
            `, [matriculaId]);
        }

        return { statusCode: 200 };
    },

    /**
     * Destranca / reativa uma matrícula trancada e garante fatura do mês corrente
     */
    async unlockEnrollment(conn, { matriculaId }) {
        const [mats] = await conn.query(
            'SELECT id, aluno_id, plano_id, dia_vencimento, valor_acordado, status FROM matriculas WHERE id = ?',
            [matriculaId]
        );
        if (mats.length === 0) {
            return { error: 'Matrícula não encontrada.', statusCode: 404 };
        }

        const mat = mats[0];
        if (mat.status !== 'trancada') {
            return { error: 'Apenas matrículas trancadas podem ser destrancadas.', statusCode: 400 };
        }

        await conn.query(`
            UPDATE matriculas SET
                status = 'ativa',
                data_fim = NULL,
                data_retorno_prevista = NULL,
                motivo_cancelamento_trancamento = NULL
            WHERE id = ?
        `, [matriculaId]);

        await conn.query(`UPDATE alunos SET status = 'ativo' WHERE id = ?`, [mat.aluno_id]);

        await this.ensureCurrentMonthInvoice(conn, {
            matriculaId,
            alunoId: mat.aluno_id,
            valor: mat.valor_acordado,
            diaVencimento: mat.dia_vencimento,
            dueDateMode: 'plus_5_days_if_past'
        });

        return { statusCode: 200 };
    },

    /**
     * Cancela definitivamente uma matrícula e inativa o aluno
     */
    async cancelEnrollment(conn, { matriculaId, motivo, cancelarFaturasAbertas = true }) {
        const [mats] = await conn.query('SELECT id, aluno_id, status, asaas_subscription_id FROM matriculas WHERE id = ?', [matriculaId]);
        if (mats.length === 0) {
            return { error: 'Matrícula não encontrada.', statusCode: 404 };
        }

        const mat = mats[0];
        if (mat.status === 'cancelada') {
            return { error: 'Esta matrícula já se encontra cancelada.', statusCode: 400 };
        }

        if (mat.asaas_subscription_id) {
            await asaasService.cancelarAssinatura(mat.asaas_subscription_id).catch(() => {});
        }

        await conn.query(`
            UPDATE matriculas SET
                status = 'cancelada',
                data_fim = CURDATE(),
                debito_recorrente = 0,
                asaas_subscription_id = NULL,
                motivo_cancelamento_trancamento = ?
            WHERE id = ?
        `, [motivo.trim(), matriculaId]);

        await conn.query(`UPDATE alunos SET status = 'inativo' WHERE id = ?`, [mat.aluno_id]);

        if (cancelarFaturasAbertas) {
            await conn.query(`
                UPDATE faturas SET
                    status = 'cancelado',
                    observacoes = CONCAT(COALESCE(observacoes, ''), ' [Cancelada por rescisão contratual em ', DATE_FORMAT(NOW(), '%d/%m/%Y'), ']')
                WHERE matricula_id = ? AND status IN ('pendente', 'atrasado')
            `, [matriculaId]);
        }

        return { statusCode: 200 };
    },

    /**
     * Realiza Upgrade ou Downgrade de plano mantendo rastreabilidade histórica
     */
    async switchEnrollmentPlan(conn, { matriculaId, novoPlanoId, novoValorAcordado, novoDiaVencimento, formaPagamento, debitoRecorrente, motivo }) {
        await this.ensurePaymentSchema(conn);
        const [mats] = await conn.query(`
            SELECT m.*, p.nome AS plano_atual_nome, p.valor_mensal AS plano_atual_valor
            FROM matriculas m
            JOIN planos p ON p.id = m.plano_id
            WHERE m.id = ?
        `, [matriculaId]);

        if (mats.length === 0) {
            return { error: 'Matrícula atual não encontrada.', statusCode: 404 };
        }

        const matAtual = mats[0];

        const [novosPlanos] = await conn.query(
            'SELECT id, nome, valor_mensal FROM planos WHERE id = ? AND ativo = 1',
            [novoPlanoId]
        );
        if (novosPlanos.length === 0) {
            return { error: 'Novo plano selecionado não encontrado ou inativo.', statusCode: 404 };
        }

        const novoPlano = novosPlanos[0];

        if (matAtual.plano_id === novoPlano.id) {
            return { error: 'O novo plano selecionado é idêntico ao plano atual.', statusCode: 400 };
        }

        const { isUpgrade, tipoTransicao, valorFinal } = classifyPlanTransition(
            matAtual.plano_atual_valor,
            novoPlano.valor_mensal,
            novoValorAcordado
        );

        const hasNovoDia = novoDiaVencimento !== undefined && novoDiaVencimento !== null && String(novoDiaVencimento).trim() !== '';
        const diaVenc = hasNovoDia ? normalizeDueDay(novoDiaVencimento) : normalizeDueDay(matAtual.dia_vencimento);
        const payCheck = normalizePaymentMethod(formaPagamento, { defaultMethod: matAtual.forma_pagamento_preferida || 'pix' });
        const formaFinal = payCheck.valid ? payCheck.value : (matAtual.forma_pagamento_preferida || 'pix');
        const debitoRecBool = debitoRecorrente !== undefined
            ? Boolean(debitoRecorrente)
            : Boolean(matAtual.debito_recorrente);
        const debitoRecFlag = (formaFinal === 'cartao_credito' && debitoRecBool) ? 1 : 0;

        if (matAtual.asaas_subscription_id) {
            await asaasService.cancelarAssinatura(matAtual.asaas_subscription_id).catch(() => {});
        }

        const motivoTransicao = `Migração para plano ${novoPlano.nome} (${tipoTransicao.toUpperCase()})${motivo ? ' - ' + motivo.trim() : ''}`;
        await conn.query(`
            UPDATE matriculas SET
                status = 'cancelada',
                data_fim = CURDATE(),
                debito_recorrente = 0,
                asaas_subscription_id = NULL,
                motivo_cancelamento_trancamento = ?
            WHERE id = ?
        `, [motivoTransicao, matriculaId]);

        const [resNovaMat] = await conn.query(`
            INSERT INTO matriculas (aluno_id, plano_id, data_inicio, dia_vencimento, valor_acordado, desconto_motivo, forma_pagamento_preferida, debito_recorrente, status)
            VALUES (?, ?, CURDATE(), ?, ?, ?, ?, ?, 'ativa')
        `, [matAtual.aluno_id, novoPlano.id, diaVenc, valorFinal, motivo ? `Migração: ${motivo}` : null, formaFinal, debitoRecFlag]);

        const novaMatriculaId = resNovaMat.insertId;

        await conn.query(`UPDATE alunos SET status = 'ativo' WHERE id = ?`, [matAtual.aluno_id]);

        const { competencia: anoMes } = computeNextDueDate(diaVenc, new Date(), 'keep_current_month');
        const [fatPendente] = await conn.query(`
            SELECT id
            FROM faturas 
            WHERE aluno_id = ? AND competencia = ? AND status = 'pendente'
            ORDER BY id DESC LIMIT 1
        `, [matAtual.aluno_id, anoMes]);

        let faturaId = null;
        if (fatPendente.length > 0) {
            faturaId = fatPendente[0].id;
            const obsTag = ` [Valor ajustado por ${tipoTransicao}]`;
            await conn.query(`
                UPDATE faturas SET
                    matricula_id = ?,
                    valor_original = ?,
                    observacoes = CONCAT(COALESCE(observacoes, ''), ?)
                WHERE id = ?
            `, [novaMatriculaId, valorFinal, obsTag, faturaId]);
        } else {
            const invRes = await this.ensureCurrentMonthInvoice(conn, {
                matriculaId: novaMatriculaId,
                alunoId: matAtual.aluno_id,
                valor: valorFinal,
                diaVencimento: diaVenc,
                dueDateMode: 'keep_current_month'
            });
            faturaId = invRes?.faturaId || null;
        }

        return {
            statusCode: 200,
            data: {
                success: true,
                nova_matricula_id: novaMatriculaId,
                fatura_id: faturaId,
                forma_pagamento: formaFinal,
                debito_recorrente: debitoRecFlag === 1,
                tipo: tipoTransicao,
                plano_anterior: matAtual.plano_atual_nome,
                novo_plano: novoPlano.nome,
                valor_novo: valorFinal,
                message: `Plano alterado com sucesso! (${isUpgrade ? 'Upgrade' : 'Downgrade'}) de "${matAtual.plano_atual_nome}" para "${novoPlano.nome}".`
            }
        };
    }
};

module.exports = MatriculaService;

