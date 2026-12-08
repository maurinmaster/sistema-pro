/**
 * PRO COMBATE - Serviço de Integração com Gateway de Pagamento Asaas (v3)
 * Criação de clientes, geração de cobranças (Pix/Boleto/Cartão) e consulta de pagamentos
 */

const crypto = require('crypto');
const PaymentLogService = require('./paymentLogService');

class AsaasService {
    constructor() {
        this.apiKey = (process.env.ASAAS_API_KEY || '').trim();
        let baseUrl = (process.env.ASAAS_API_URL || 'https://sandbox.asaas.com/api/v3').replace(/\/+$/, '');
        if (this.apiKey.startsWith('$aact_prod_') && baseUrl.includes('sandbox.asaas.com')) {
            baseUrl = 'https://api.asaas.com/v3';
        }
        this.baseUrl = baseUrl;
    }

    /**
     * Valida o token recebido no cabeçalho asaas-access-token contra um ou mais tokens
     * configurados em ASAAS_WEBHOOK_TOKEN (separados por vírgula) usando comparação timing-safe.
     */
    isValidWebhookToken(receivedToken) {
        const raw = (process.env.ASAAS_WEBHOOK_TOKEN || '').trim();
        if (!raw) {
            if (process.env.NODE_ENV === 'test') return true;
            console.warn('[Asaas] ASAAS_WEBHOOK_TOKEN não configurado; rejeitando webhook (fail-closed).');
            return false;
        }
        if (!receivedToken || typeof receivedToken !== 'string') return false;

        const expectedTokens = raw.split(',').map(t => t.trim()).filter(Boolean);
        if (expectedTokens.length === 0) {
            return process.env.NODE_ENV === 'test';
        }

        const receivedBuf = Buffer.from(receivedToken.trim(), 'utf8');
        return expectedTokens.some((expected) => {
            const expectedBuf = Buffer.from(expected, 'utf8');
            if (receivedBuf.length !== expectedBuf.length) return false;
            return crypto.timingSafeEqual(receivedBuf, expectedBuf);
        });
    }

    /**
     * Verifica se o gateway Asaas está com credencial configurada
     */
    isConfigured() {
        if (process.env.NODE_ENV === 'test') {
            return false;
        }
        return Boolean(this.apiKey && this.apiKey.length > 10 && !this.apiKey.startsWith('mock_'));
    }

    /**
     * Limpa caracteres não numéricos de CPF/CNPJ/Telefone
     */
    cleanDigits(val) {
        if (!val) return '';
        return String(val).replace(/\D/g, '');
    }

    /**
     * Limpa telefone para envio ao Asaas (10-11 dígitos nacionais, removendo DDI 55 quando presente)
     */
    cleanBrazilianPhone(val) {
        const digits = this.cleanDigits(val);
        if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
            return digits.slice(2);
        }
        return digits;
    }

    /**
     * Cabeçalhos HTTP padrão para chamadas à API do Asaas
     */
    getHeaders() {
        return {
            'Content-Type': 'application/json',
            'access_token': this.apiKey,
            'User-Agent': 'ProCombate/1.0'
        };
    }

    /**
     * Constrói um erro estruturado com metadados retornados pela API do Asaas.
     */
    buildAsaasError(httpStatus, data, fallbackMsg, operation, paymentId = null) {
        const errorsArr = Array.isArray(data?.errors) ? data.errors : null;
        const msg = errorsArr && errorsArr.length > 0
            ? errorsArr.map(e => e.description || e.code).filter(Boolean).join('; ')
            : fallbackMsg;
        const err = new Error(msg || fallbackMsg);
        err.asaasStatus = httpStatus || null;
        err.asaasErrors = errorsArr;
        err.asaasCode = errorsArr && errorsArr.length > 0 ? (errorsArr[0].code || null) : null;
        err.asaasOperation = operation;
        if (paymentId) err.asaasPaymentId = paymentId;
        return err;
    }

    /**
     * Registra a falha do Asaas no sistema de log persistente sem duplicar registros.
     */
    async logServiceFailure(operacao, err, context = {}) {
        if (!err || err._loggedByPaymentLog) return;
        const info = PaymentLogService.extractAsaasErrorInfo(err);
        err._loggedByPaymentLog = true;
        await PaymentLogService.recordFailure({
            gateway: 'asaas',
            operacao: err.asaasOperation || operacao,
            alunoId: context.alunoId || null,
            referenciaTipo: context.referenciaTipo || null,
            referenciaId: context.referenciaId || null,
            paymentId: info.paymentId || context.paymentId || null,
            httpStatus: info.httpStatus,
            codigoErro: info.codigoErro,
            mensagemErro: info.mensagemErro,
            detalhes: info.detalhes,
            origemRota: context.origemRota || null
        });
    }

    /**
     * Cria ou busca um cliente existente no Asaas
     */
    async criarOuBuscarCliente({ nome, email, cpfCnpj, telefone, alunoId, context = {} }) {
        const cleanCpf = this.cleanDigits(cpfCnpj);
        const cleanPhone = this.cleanBrazilianPhone(telefone);

        if (!this.isConfigured()) {
            return {
                id: `cus_mock_${alunoId || Date.now()}`,
                name: nome,
                email: email,
                cpfCnpj: cleanCpf || '00000000000',
                phone: cleanPhone || '11999999999',
                is_mock: true
            };
        }

        try {
            // 1. Tenta buscar cliente existente por email ou CPF
            const searchParam = cleanCpf ? `cpfCnpj=${cleanCpf}` : `email=${encodeURIComponent(email)}`;
            const searchRes = await fetch(`${this.baseUrl}/customers?${searchParam}`, {
                method: 'GET',
                headers: this.getHeaders()
            });

            if (searchRes.ok) {
                const searchData = await searchRes.json();
                if (searchData.data && searchData.data.length > 0) {
                    const existing = searchData.data[0];
                    if (existing && existing.id && existing.notificationDisabled !== true) {
                        fetch(`${this.baseUrl}/customers/${encodeURIComponent(existing.id)}`, {
                            method: 'PUT',
                            headers: this.getHeaders(),
                            body: JSON.stringify({ notificationDisabled: true })
                        }).catch(() => {});
                    }
                    return existing;
                }
            }

            // 2. Se não encontrou, cria um novo cliente no Asaas (desativando notificações nativas duplicadas do Asaas)
            const payload = {
                name: nome,
                email: email,
                cpfCnpj: cleanCpf || undefined,
                phone: cleanPhone || undefined,
                mobilePhone: cleanPhone || undefined,
                externalReference: alunoId ? String(alunoId) : undefined,
                notificationDisabled: true
            };

            const createRes = await fetch(`${this.baseUrl}/customers`, {
                method: 'POST',
                headers: this.getHeaders(),
                body: JSON.stringify(payload)
            });

            const createData = await createRes.json().catch(() => ({}));
            if (!createRes.ok) {
                throw this.buildAsaasError(createRes.status, createData, 'Erro ao cadastrar cliente no Asaas', 'criar_cliente');
            }

            return createData;
        } catch (err) {
            console.error('[AsaasService] Falha ao criar/buscar cliente:', err.message);
            await this.logServiceFailure('criar_cliente', err, { alunoId, ...context });
            throw err;
        }
    }

    /**
     * Cria uma nova cobrança no Asaas para o Exame de Graduação
     */
    async criarCobranca({ customerId, valor, vencimento, descricao, externalReference, billingType = 'PIX', context = {} }) {
        const valNum = parseFloat(valor);
        if (isNaN(valNum) || valNum <= 0) {
            throw new Error('Valor da cobrança deve ser numérico e maior que zero.');
        }

        const validBillingTypes = ['PIX', 'BOLETO', 'CREDIT_CARD', 'UNDEFINED'];
        const bType = validBillingTypes.includes(String(billingType).toUpperCase()) 
            ? String(billingType).toUpperCase() 
            : 'PIX';

        // Data de vencimento (mínimo hoje)
        let dueDate = vencimento;
        if (!dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
            const d = new Date();
            d.setDate(d.getDate() + 3);
            dueDate = d.toISOString().split('T')[0];
        }

        if (!this.isConfigured()) {
            const mockPaymentId = `pay_mock_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
            const mockPixCopyPaste = `00020101021226840014br.gov.bcb.pix2562pro-combate-exame-${mockPaymentId}520400005303986540${valNum.toFixed(2)}5802BR5916PRO COMBATE6009SAO PAULO62070503***6304ABCD`;
            
            return {
                id: mockPaymentId,
                customer: customerId,
                value: valNum,
                netValue: valNum,
                billingType: bType,
                status: 'PENDING',
                dueDate: dueDate,
                description: descricao || 'Taxa de Exame de Graduação - PRO COMBATE',
                invoiceUrl: `https://sandbox.asaas.com/i/${mockPaymentId}`,
                bankSlipUrl: null,
                pixQrCode: {
                    encodedImage: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
                    payload: mockPixCopyPaste,
                    expirationDate: `${dueDate} 23:59:59`
                },
                is_mock: true
            };
        }

        try {
            const payload = {
                customer: customerId,
                billingType: bType,
                value: valNum,
                dueDate: dueDate,
                description: descricao || 'Taxa de Inscrição no Exame de Graduação',
                externalReference: externalReference || undefined,
                postalService: false
            };

            const res = await fetch(`${this.baseUrl}/payments`, {
                method: 'POST',
                headers: this.getHeaders(),
                body: JSON.stringify(payload)
            });

            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw this.buildAsaasError(res.status, data, 'Erro ao gerar cobrança no Asaas', 'criar_cobranca');
            }

            // Se a cobrança for Pix ou indefinida, busca o QR Code Pix imediatamente (com 1 retry breve)
            let pixData = null;
            if (bType === 'PIX' || bType === 'UNDEFINED') {
                try {
                    pixData = await this.obterPixQrCode(data.id, context);
                } catch (pixErr) {
                    console.warn('[AsaasService] Não foi possível carregar QR Code Pix imediato:', pixErr.message);
                }
                if (!pixData || !pixData.payload) {
                    await new Promise((resolve) => setTimeout(resolve, 600));
                    try {
                        pixData = await this.obterPixQrCode(data.id, context);
                    } catch (retryErr) {
                        console.warn('[AsaasService] Retry de QR Code Pix também falhou:', retryErr.message);
                    }
                }
            }

            return {
                id: data.id,
                customer: data.customer,
                value: data.value,
                netValue: data.netValue,
                billingType: data.billingType,
                status: data.status,
                dueDate: data.dueDate,
                description: data.description,
                invoiceUrl: data.invoiceUrl,
                bankSlipUrl: data.bankSlipUrl || null,
                pixQrCode: pixData,
                is_mock: false
            };
        } catch (err) {
            console.error('[AsaasService] Falha ao criar cobrança:', err.message);
            await this.logServiceFailure('criar_cobranca', err, context);
            throw err;
        }
    }

    /**
     * Obtém o QR Code e chave Copia e Cola para pagamento Pix no Asaas
     */
    async obterPixQrCode(paymentId, context = {}) {
        if (!paymentId) return null;

        if (!this.isConfigured() || String(paymentId).startsWith('pay_mock_')) {
            return {
                encodedImage: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
                payload: `00020101021226840014br.gov.bcb.pix2562pro-combate-pix-${paymentId}5204000053039865802BR5916PRO COMBATE6009SAO PAULO62070503***6304ABCD`,
                expirationDate: '2026-12-31 23:59:59',
                is_mock: true
            };
        }

        try {
            const res = await fetch(`${this.baseUrl}/payments/${paymentId}/pixQrCode`, {
                method: 'GET',
                headers: this.getHeaders()
            });

            if (!res.ok) {
                const errData = await res.json().catch(() => ({}));
                throw this.buildAsaasError(res.status, errData, 'Erro ao buscar Pix QR Code no Asaas', 'obter_pix_qrcode', paymentId);
            }

            return await res.json();
        } catch (err) {
            console.error('[AsaasService] Erro ao obter Pix QR Code:', err.message);
            await this.logServiceFailure('obter_pix_qrcode', err, { paymentId, ...context });
            throw err;
        }
    }

    /**
     * Detecta a bandeira do cartão a partir dos primeiros dígitos
     */
    detectCardBrand(number) {
        const clean = String(number || '').replace(/\D/g, '');
        if (/^4/.test(clean)) return 'VISA';
        if (/^(5[1-5]|222[1-9]|22[3-9]|2[3-6]|27[0-1]|2720)/.test(clean)) return 'MASTERCARD';
        if (/^(4011|4312|4389|4514|4576|5041|5066|5067|5090|6277|6362|6363|6504|6505|6506|6507|6509|6516|6550)/.test(clean)) return 'ELO';
        if (/^3[47]/.test(clean)) return 'AMEX';
        if (/^(606282|3841)/.test(clean)) return 'HIPERCARD';
        return 'DESCONHECIDA';
    }

    /**
     * Processa pagamento direto com cartão de crédito via Asaas
     */
    async pagarComCartao({ paymentId, customerId, valor, vencimento, descricao, externalReference, creditCard, creditCardHolderInfo, remoteIp, context = {} }) {
        if (!creditCard || !creditCard.number || !creditCard.holderName || !creditCard.expiryMonth || !creditCard.expiryYear || !creditCard.ccv) {
            throw new Error('Todos os dados do cartão de crédito são obrigatórios (número, titular, validade e CVV).');
        }

        const cleanCardNumber = this.cleanDigits(creditCard.number);
        if (cleanCardNumber.length < 13 || cleanCardNumber.length > 19) {
            throw new Error('Número de cartão de crédito inválido.');
        }

        const cleanCcv = this.cleanDigits(creditCard.ccv);
        if (cleanCcv.length < 3 || cleanCcv.length > 4) {
            throw new Error('Código de segurança (CVV) inválido.');
        }

        let expMonth = String(creditCard.expiryMonth).padStart(2, '0');
        let expYear = String(creditCard.expiryYear);
        if (expYear.length === 2) expYear = '20' + expYear;

        const valNum = parseFloat(valor);
        const cardBrand = this.detectCardBrand(cleanCardNumber);
        const last4 = cleanCardNumber.slice(-4);

        if (!this.isConfigured() || (paymentId && String(paymentId).startsWith('pay_mock_'))) {
            const mockId = paymentId || `pay_mock_card_${Date.now()}`;
            return {
                id: mockId,
                status: 'CONFIRMED',
                billingType: 'CREDIT_CARD',
                value: valNum || 100,
                netValue: valNum || 100,
                creditCard: {
                    creditCardNumber: last4,
                    creditCardBrand: cardBrand !== 'DESCONHECIDA' ? cardBrand : 'MASTERCARD'
                },
                is_mock: true
            };
        }

        try {
            const cardPayload = {
                holderName: creditCard.holderName.trim().toUpperCase(),
                number: cleanCardNumber,
                expiryMonth: expMonth,
                expiryYear: expYear,
                ccv: cleanCcv
            };

            const holderPayload = {
                name: (creditCardHolderInfo?.name || creditCard.holderName).trim(),
                email: creditCardHolderInfo?.email || 'financeiro@aluno.com',
                cpfCnpj: this.cleanDigits(creditCardHolderInfo?.cpfCnpj || '00000000000'),
                postalCode: this.cleanDigits(creditCardHolderInfo?.postalCode || '01001000'),
                addressNumber: creditCardHolderInfo?.addressNumber || 'S/N',
                addressComplement: creditCardHolderInfo?.addressComplement || null,
                phone: this.cleanBrazilianPhone(creditCardHolderInfo?.phone || '11999999999'),
                mobilePhone: this.cleanBrazilianPhone(creditCardHolderInfo?.phone || '11999999999')
            };

            // Se já tiver um paymentId existente no Asaas
            if (paymentId && !String(paymentId).startsWith('pay_mock_')) {
                const payRes = await fetch(`${this.baseUrl}/payments/${paymentId}/payWithCreditCard`, {
                    method: 'POST',
                    headers: this.getHeaders(),
                    body: JSON.stringify({
                        creditCard: cardPayload,
                        creditCardHolderInfo: holderPayload
                    })
                });

                const payData = await payRes.json().catch(() => ({}));
                if (payRes.ok && (payData.status === 'CONFIRMED' || payData.status === 'RECEIVED')) {
                    return payData;
                } else if (!payRes.ok) {
                    throw this.buildAsaasError(payRes.status, payData, 'Erro ao processar pagamento com cartão', 'pagar_cartao', paymentId);
                }
            }

            // Caso não tenha paymentId ou precise criar nova cobrança de cartão
            let dueDate = vencimento;
            if (!dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
                dueDate = new Date().toISOString().split('T')[0];
            }

            const createRes = await fetch(`${this.baseUrl}/payments`, {
                method: 'POST',
                headers: this.getHeaders(),
                body: JSON.stringify({
                    customer: customerId,
                    billingType: 'CREDIT_CARD',
                    value: valNum,
                    dueDate: dueDate,
                    description: descricao || 'Pagamento com Cartão de Crédito - PRO COMBATE',
                    externalReference: externalReference || undefined,
                    creditCard: cardPayload,
                    creditCardHolderInfo: holderPayload,
                    remoteIp: remoteIp || undefined
                })
            });

            const createData = await createRes.json().catch(() => ({}));
            if (!createRes.ok) {
                throw this.buildAsaasError(createRes.status, createData, 'Erro ao processar cobrança no cartão', 'pagar_cartao');
            }

            return createData;
        } catch (err) {
            console.error('[AsaasService] Falha ao processar pagamento por cartão:', err.message);
            await this.logServiceFailure('pagar_cartao', err, { paymentId, ...context });
            throw err;
        }
    }

    /**
     * Consulta o status atualizado de uma cobrança no Asaas
     */
    async consultarCobranca(paymentId, context = {}) {
        if (!paymentId) return null;

        if (!this.isConfigured() || String(paymentId).startsWith('pay_mock_')) {
            return {
                id: paymentId,
                status: 'PENDING',
                is_mock: true
            };
        }

        try {
            const res = await fetch(`${this.baseUrl}/payments/${paymentId}`, {
                method: 'GET',
                headers: this.getHeaders()
            });

            if (!res.ok) {
                const errData = await res.json().catch(() => ({}));
                throw this.buildAsaasError(res.status, errData, 'Falha ao consultar cobrança no Asaas', 'consultar_cobranca', paymentId);
            }

            return await res.json();
        } catch (err) {
            console.error('[AsaasService] Erro ao consultar cobrança:', err.message);
            await this.logServiceFailure('consultar_cobranca', err, { paymentId, ...context });
            throw err;
        }
    }

    /**
     * Informa ao Asaas que uma cobrança em aberto foi recebida manualmente em dinheiro/balcão.
     */
    async confirmarRecebimentoEmDinheiro(paymentId, { valor = null, dataPagamento = null, notifyCustomer = false, context = {} } = {}) {
        if (!paymentId) return null;

        if (!this.isConfigured() || String(paymentId).startsWith('pay_mock_')) {
            return {
                id: paymentId,
                status: 'RECEIVED_IN_CASH',
                is_mock: true
            };
        }

        const paymentDate = (dataPagamento && /^\d{4}-\d{2}-\d{2}$/.test(dataPagamento))
            ? dataPagamento
            : new Date().toISOString().split('T')[0];

        const payload = {
            paymentDate,
            notifyCustomer: Boolean(notifyCustomer)
        };
        const valNum = parseFloat(valor);
        if (!isNaN(valNum) && valNum > 0) {
            payload.value = valNum;
        }

        try {
            const res = await fetch(`${this.baseUrl}/payments/${encodeURIComponent(paymentId)}/receiveInCash`, {
                method: 'POST',
                headers: this.getHeaders(),
                body: JSON.stringify(payload)
            });

            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw this.buildAsaasError(res.status, data, 'Falha ao confirmar recebimento em dinheiro no Asaas', 'confirmar_recebimento_dinheiro', paymentId);
            }

            return data;
        } catch (err) {
            console.error('[AsaasService] Erro ao confirmar recebimento em dinheiro:', err.message);
            await this.logServiceFailure('confirmar_recebimento_dinheiro', err, { paymentId, ...context });
            throw err;
        }
    }

    /**
     * Cancela/remove uma cobrança pendente no Asaas.
     */
    async cancelarCobranca(paymentId, context = {}) {
        if (!paymentId) return null;

        if (!this.isConfigured() || String(paymentId).startsWith('pay_mock_')) {
            return {
                id: paymentId,
                deleted: true,
                is_mock: true
            };
        }

        try {
            const res = await fetch(`${this.baseUrl}/payments/${encodeURIComponent(paymentId)}`, {
                method: 'DELETE',
                headers: this.getHeaders()
            });

            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw this.buildAsaasError(res.status, data, 'Falha ao cancelar cobrança no Asaas', 'cancelar_cobranca', paymentId);
            }

            return data;
        } catch (err) {
            console.error('[AsaasService] Erro ao cancelar cobrança:', err.message);
            await this.logServiceFailure('cancelar_cobranca', err, { paymentId, ...context });
            throw err;
        }
    }

    /**
     * Cria uma assinatura de débito recorrente no cartão de crédito via Asaas (/subscriptions).
     */
    async criarAssinaturaRecorrente({
        customerId,
        valor,
        nextDueDate,
        cycle = 'MONTHLY',
        descricao,
        externalReference,
        creditCard = null,
        creditCardHolderInfo = null,
        remoteIp = null,
        context = {}
    }) {
        const valNum = parseFloat(valor);
        if (isNaN(valNum) || valNum <= 0) {
            throw new Error('Valor da assinatura recorrente deve ser maior que zero.');
        }

        const validCycles = new Set(['MONTHLY', 'QUARTERLY', 'SEMIANNUALLY', 'YEARLY']);
        const finalCycle = validCycles.has(String(cycle || '').toUpperCase())
            ? String(cycle).toUpperCase()
            : 'MONTHLY';

        const hojeIso = new Date().toISOString().split('T')[0];
        let dueDate = nextDueDate && /^\d{4}-\d{2}-\d{2}$/.test(nextDueDate) ? nextDueDate : hojeIso;
        if (dueDate < hojeIso) dueDate = hojeIso;

        let cardPayload = null;
        let holderPayload = null;
        let cardBrand = null;
        let last4 = null;

        if (creditCard) {
            if (!creditCard.number || !creditCard.holderName || !creditCard.expiryMonth || !creditCard.expiryYear || !creditCard.ccv) {
                throw new Error('Todos os dados do cartão de crédito são obrigatórios (número, titular, validade e CVV).');
            }
            const cleanCardNumber = this.cleanDigits(creditCard.number);
            if (cleanCardNumber.length < 13 || cleanCardNumber.length > 19) {
                throw new Error('Número de cartão de crédito inválido.');
            }
            const cleanCcv = this.cleanDigits(creditCard.ccv);
            if (cleanCcv.length < 3 || cleanCcv.length > 4) {
                throw new Error('Código de segurança (CVV) inválido.');
            }
            const expMonth = String(creditCard.expiryMonth).padStart(2, '0');
            let expYear = String(creditCard.expiryYear);
            if (expYear.length === 2) expYear = '20' + expYear;

            cardBrand = this.detectCardBrand(cleanCardNumber);
            last4 = cleanCardNumber.slice(-4);

            cardPayload = {
                holderName: creditCard.holderName.trim().toUpperCase(),
                number: cleanCardNumber,
                expiryMonth: expMonth,
                expiryYear: expYear,
                ccv: cleanCcv
            };

            holderPayload = {
                name: (creditCardHolderInfo?.name || creditCard.holderName).trim(),
                email: creditCardHolderInfo?.email || 'financeiro@aluno.com',
                cpfCnpj: this.cleanDigits(creditCardHolderInfo?.cpfCnpj || '00000000000'),
                postalCode: this.cleanDigits(creditCardHolderInfo?.postalCode || '01001000'),
                addressNumber: creditCardHolderInfo?.addressNumber || 'S/N',
                addressComplement: creditCardHolderInfo?.addressComplement || null,
                phone: this.cleanBrazilianPhone(creditCardHolderInfo?.phone || '11999999999'),
                mobilePhone: this.cleanBrazilianPhone(creditCardHolderInfo?.phone || '11999999999')
            };
        }

        if (!this.isConfigured()) {
            const mockSubId = `sub_mock_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
            const mockFirstPayId = `pay_mock_sub_${Date.now()}`;
            return {
                id: mockSubId,
                customer: customerId,
                billingType: 'CREDIT_CARD',
                value: valNum,
                nextDueDate: dueDate,
                cycle: finalCycle,
                status: 'ACTIVE',
                description: descricao || 'Assinatura Mensal Recorrente - PRO COMBATE',
                invoiceUrl: `https://sandbox.asaas.com/i/${mockFirstPayId}`,
                firstPayment: {
                    id: mockFirstPayId,
                    status: cardPayload ? 'CONFIRMED' : 'PENDING',
                    billingType: 'CREDIT_CARD',
                    dueDate,
                    invoiceUrl: `https://sandbox.asaas.com/i/${mockFirstPayId}`,
                    is_mock: true
                },
                ...(cardPayload ? {
                    creditCard: {
                        creditCardNumber: last4,
                        creditCardBrand: cardBrand !== 'DESCONHECIDA' ? cardBrand : 'MASTERCARD'
                    }
                } : {}),
                is_mock: true
            };
        }

        try {
            const payload = {
                customer: customerId,
                billingType: 'CREDIT_CARD',
                value: valNum,
                nextDueDate: dueDate,
                cycle: finalCycle,
                description: descricao || 'Assinatura Mensal Recorrente - PRO COMBATE',
                externalReference: externalReference || undefined
            };

            if (cardPayload) {
                payload.creditCard = cardPayload;
                payload.creditCardHolderInfo = holderPayload;
                if (remoteIp) payload.remoteIp = remoteIp;
            }

            const res = await fetch(`${this.baseUrl}/subscriptions`, {
                method: 'POST',
                headers: this.getHeaders(),
                body: JSON.stringify(payload)
            });

            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw this.buildAsaasError(res.status, data, 'Erro ao criar assinatura recorrente no Asaas', 'criar_assinatura_recorrente');
            }

            let firstPayment = null;
            try {
                firstPayment = await this.obterPrimeiraCobrancaAssinatura(data.id, context);
            } catch (firstErr) {
                console.warn('[AsaasService] Aviso ao buscar 1a cobrança da assinatura:', firstErr.message);
            }

            return {
                ...data,
                firstPayment,
                invoiceUrl: firstPayment?.invoiceUrl || data.invoiceUrl || null,
                is_mock: false
            };
        } catch (err) {
            console.error('[AsaasService] Falha ao criar assinatura recorrente:', err.message);
            await this.logServiceFailure('criar_assinatura_recorrente', err, context);
            throw err;
        }
    }

    /**
     * Busca a primeira cobrança gerada para uma assinatura recorrente no Asaas.
     */
    async obterPrimeiraCobrancaAssinatura(subscriptionId, context = {}) {
        if (!subscriptionId) return null;

        if (!this.isConfigured() || String(subscriptionId).startsWith('sub_mock_')) {
            const mockPayId = `pay_mock_sub_${Date.now()}`;
            return {
                id: mockPayId,
                status: 'PENDING',
                billingType: 'CREDIT_CARD',
                invoiceUrl: `https://sandbox.asaas.com/i/${mockPayId}`,
                is_mock: true
            };
        }

        try {
            const fetchPayments = async () => {
                const res = await fetch(`${this.baseUrl}/subscriptions/${encodeURIComponent(subscriptionId)}/payments?limit=1`, {
                    method: 'GET',
                    headers: this.getHeaders()
                });
                const json = await res.json().catch(() => ({}));
                if (!res.ok) {
                    throw this.buildAsaasError(res.status, json, 'Falha ao consultar cobranças da assinatura no Asaas', 'obter_cobranca_assinatura');
                }
                return Array.isArray(json.data) && json.data.length > 0 ? json.data[0] : null;
            };

            let payment = await fetchPayments();
            if (!payment) {
                await new Promise((resolve) => setTimeout(resolve, 500));
                payment = await fetchPayments();
            }
            return payment;
        } catch (err) {
            console.error('[AsaasService] Erro ao obter 1a cobrança da assinatura:', err.message);
            await this.logServiceFailure('obter_cobranca_assinatura', err, context);
            throw err;
        }
    }

    /**
     * Cancela uma assinatura recorrente ativa no Asaas.
     */
    async cancelarAssinatura(subscriptionId, context = {}) {
        if (!subscriptionId) return null;

        if (!this.isConfigured() || String(subscriptionId).startsWith('sub_mock_')) {
            return {
                id: subscriptionId,
                deleted: true,
                is_mock: true
            };
        }

        try {
            const res = await fetch(`${this.baseUrl}/subscriptions/${encodeURIComponent(subscriptionId)}`, {
                method: 'DELETE',
                headers: this.getHeaders()
            });

            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw this.buildAsaasError(res.status, data, 'Falha ao cancelar assinatura no Asaas', 'cancelar_assinatura');
            }

            return data;
        } catch (err) {
            console.error('[AsaasService] Erro ao cancelar assinatura:', err.message);
            await this.logServiceFailure('cancelar_assinatura', err, context);
            throw err;
        }
    }

    /**
     * Monta mensagem padronizada de envio do link de pagamento no cartão (Asaas).
     */
    buildWhatsAppPaymentLinkMessage({ alunoNome, planoNome, competencia, valor, dataVencimento, invoiceUrl, debitoRecorrente = false }) {
        const primeiroNome = String(alunoNome || 'Atleta').trim().split(/\s+/)[0] || 'Atleta';
        const valorNum = Number(valor || 0);
        const valorFmt = valorNum.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

        let compFmt = competencia || '';
        if (/^\d{4}-\d{2}$/.test(compFmt)) {
            const [ano, mes] = compFmt.split('-');
            compFmt = `${mes}/${ano}`;
        }

        let vencFmt = '';
        if (dataVencimento) {
            const dt = new Date(dataVencimento);
            if (!isNaN(dt.getTime())) {
                vencFmt = dt.toLocaleDateString('pt-BR', { timeZone: 'UTC' });
            }
        }

        const formaTexto = debitoRecorrente
            ? '*Cartão de Crédito (Débito Recorrente)*'
            : '*Cartão de Crédito*';

        const linhas = [
            `Olá, ${primeiroNome}!`,
            `Segue o link seguro para pagamento no ${formaTexto} referente ao plano *${planoNome || 'PRO COMBATE'}*${compFmt ? ` (${compFmt})` : ''}:`,
            `• Valor: *${valorFmt}*`
        ];
        if (vencFmt) {
            linhas.push(`• Vencimento: *${vencFmt}*`);
        }
        if (debitoRecorrente) {
            linhas.push('• Modalidade: *Débito Recorrente automático no cartão todo mês*');
        }
        linhas.push('', `Acesse o link para concluir:`, String(invoiceUrl || '').trim(), '', 'Qualquer dúvida, conte com a equipe PRO COMBATE!');
        return linhas.join('\n');
    }

    /**
     * Gera URL oficial wa.me com a mensagem pré-preenchida para envio via WhatsApp.
     */
    buildWhatsAppShareUrl(telefone, mensagem) {
        let digits = this.cleanDigits(telefone);
        if (!digits || digits.length < 10) return null;
        if ((digits.length === 10 || digits.length === 11) && !digits.startsWith('55')) {
            digits = `55${digits}`;
        }
        return `https://wa.me/${digits}?text=${encodeURIComponent(String(mensagem || '').trim())}`;
    }
}

module.exports = new AsaasService();

