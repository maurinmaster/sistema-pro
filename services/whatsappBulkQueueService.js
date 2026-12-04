const crypto = require('crypto');
const whatsappService = require('./whatsappService');

const DEFAULT_DAILY_BULK_LIMIT = 150;
const MAX_CONSECUTIVE_FAILURES = 3;
const MAX_HISTORY_ITEMS = 10;

const BULK_PROFILES = {
    seguro: {
        key: 'seguro',
        label: 'Seguro (Recomendado)',
        description: '15–30s entre mensagens + pausa de 2–3 min a cada 10 envios',
        minDelayMs: 15000,
        maxDelayMs: 30000,
        batchSize: 10,
        batchRestMinMs: 120000,
        batchRestMaxMs: 180000,
        simulateTyping: true
    },
    ultra_seguro: {
        key: 'ultra_seguro',
        label: 'Ultra Seguro (Número Novo)',
        description: '25–45s entre mensagens + pausa de 3–4 min a cada 8 envios',
        minDelayMs: 25000,
        maxDelayMs: 45000,
        batchSize: 8,
        batchRestMinMs: 180000,
        batchRestMaxMs: 240000,
        simulateTyping: true
    },
    moderado: {
        key: 'moderado',
        label: 'Moderado (Número Antigo)',
        description: '8–16s entre mensagens + pausa de 1–1,5 min a cada 12 envios',
        minDelayMs: 8000,
        maxDelayMs: 16000,
        batchSize: 12,
        batchRestMinMs: 60000,
        batchRestMaxMs: 90000,
        simulateTyping: true
    }
};

function getProfileConfig(profileKey) {
    const cleanKey = typeof profileKey === 'string' ? profileKey.trim() : '';
    return BULK_PROFILES[cleanKey] || BULK_PROFILES.seguro;
}

function pickRandomDelayMs(minMs, maxMs) {
    const safeMin = Math.max(0, Math.floor(Number(minMs) || 0));
    const safeMax = Math.max(0, Math.floor(Number(maxMs) || 0));
    if (safeMax <= safeMin) return safeMin;
    return crypto.randomInt(safeMin, safeMax + 1);
}

function getBahiaDateKey(now = new Date()) {
    const date = now instanceof Date ? now : new Date(now);
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bahia',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(date);
}

function isWithinBusinessHours(now = new Date()) {
    const date = now instanceof Date ? now : new Date(now);
    const hourStr = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Bahia',
        hour: '2-digit',
        hour12: false
    }).format(date);
    const hour = Number(hourStr);
    return Number.isFinite(hour) && hour >= 8 && hour < 21;
}

function stripAccents(str) {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
}

function extractFirstName(nomeCompleto) {
    const clean = String(nomeCompleto || '').trim();
    if (!clean) return 'Atleta';
    return clean.split(/\s+/)[0] || 'Atleta';
}

function personalizeBulkText(text, primeiroNome) {
    const cleanText = typeof text === 'string' ? text.trim() : '';
    if (!cleanText) return '';
    const nome = String(primeiroNome || '').trim();
    if (!nome || nome.toLowerCase() === 'atleta') return cleanText;

    const normalizedText = stripAccents(cleanText);
    const normalizedName = stripAccents(nome);
    if (normalizedName && normalizedText.includes(normalizedName)) {
        return cleanText;
    }

    const saudacoes = ['Olá', 'Oi', 'Fala'];
    const saudacao = saudacoes[crypto.randomInt(0, saudacoes.length)];
    return `${saudacao}, ${nome}!\n\n${cleanText}`;
}

function prepareBulkItems(recipients, buildMessageFn, { personalizeGreeting = true, normalizePhoneFn } = {}) {
    const list = Array.isArray(recipients) ? recipients : [];
    const normalizeFn = typeof normalizePhoneFn === 'function'
        ? normalizePhoneFn
        : whatsappService.normalizePhoneToDigits.bind(whatsappService);

    const seenPhones = new Set();
    const items = [];
    let ignorados = 0;
    let duplicados = 0;

    for (const r of list) {
        if (!r || r.receber_whatsapp === 0 || r.receber_whatsapp === false) {
            ignorados++;
            continue;
        }

        const rawPhone = r.telefone_whatsapp || r.telefone || '';
        const digits = normalizeFn(rawPhone);
        if (!digits) {
            ignorados++;
            continue;
        }

        if (seenPhones.has(digits)) {
            duplicados++;
            ignorados++;
            continue;
        }
        seenPhones.add(digits);

        const nomeCompleto = String(r.nome_completo || r.nome || '').trim();
        const primeiroNome = extractFirstName(nomeCompleto);
        const builtText = typeof buildMessageFn === 'function' ? buildMessageFn(r) : String(r.texto || '');
        const finalText = personalizeGreeting
            ? personalizeBulkText(builtText, primeiroNome)
            : String(builtText || '').trim();

        if (!finalText) {
            ignorados++;
            continue;
        }

        items.push({
            id: r.id || null,
            nome: nomeCompleto || primeiroNome,
            primeiroNome,
            telefone: digits,
            texto: finalText
        });
    }

    return { items, ignorados, duplicados };
}

function estimateDurationSeconds(count, profileKey = 'seguro') {
    const total = Math.max(0, Math.floor(Number(count) || 0));
    if (total <= 0) return 0;
    const profile = getProfileConfig(profileKey);
    const avgDelayMs = (profile.minDelayMs + profile.maxDelayMs) / 2;
    const avgBatchRestMs = (profile.batchRestMinMs + profile.batchRestMaxMs) / 2;
    const messageIntervals = Math.max(0, total - 1);
    const batchRestCount = profile.batchSize > 0
        ? Math.floor(messageIntervals / profile.batchSize)
        : 0;
    const typingOverheadMs = total * (profile.simulateTyping ? 2250 : 250);
    const totalMs = (messageIntervals * avgDelayMs) + (batchRestCount * avgBatchRestMs) + typingOverheadMs;
    return Math.max(1, Math.round(totalMs / 1000));
}

class WhatsAppBulkQueueService {
    constructor() {
        this.activeCampaign = null;
        this.history = [];
        this.dailyLimit = DEFAULT_DAILY_BULK_LIMIT;
        this.dailyKey = getBahiaDateKey();
        this.dailySentCount = 0;

        this._activeTimer = null;
        this._wakeWaiter = null;
        this._runningPromise = null;
        this._runtimeHooks = null;
    }

    _getNow(nowFn) {
        return typeof nowFn === 'function' ? nowFn() : new Date();
    }

    syncDailyCounter(now = new Date()) {
        const key = getBahiaDateKey(now);
        if (key !== this.dailyKey) {
            this.dailyKey = key;
            this.dailySentCount = 0;
        }
    }

    getQuota(now = new Date()) {
        this.syncDailyCounter(now);
        return {
            limite_diario: this.dailyLimit,
            enviados_hoje: this.dailySentCount,
            restantes_hoje: Math.max(0, this.dailyLimit - this.dailySentCount),
            data_referencia: this.dailyKey
        };
    }

    serializeCampaign(campaign) {
        if (!campaign) return null;
        const restantes = Math.max(0, campaign._queue.length - campaign._cursor);
        return {
            id: campaign.id,
            titulo: campaign.titulo,
            perfil: campaign.perfil,
            perfil_label: campaign.perfil_label,
            status: campaign.status,
            motivo_pausa: campaign.motivo_pausa || null,
            apenas_horario_comercial: Boolean(campaign.apenas_horario_comercial),
            personalizar_saudacao: Boolean(campaign.personalizar_saudacao),
            total_alvo: campaign.total_alvo,
            total_fila: campaign.total_fila,
            enviados: campaign.enviados,
            ignorados: campaign.ignorados,
            duplicados: campaign.duplicados,
            falhas: campaign.falhas,
            falhas_consecutivas: campaign.falhas_consecutivas,
            restantes,
            destinatario_atual: campaign.destinatario_atual || null,
            em_pausa_lote: Boolean(campaign.em_pausa_lote),
            proximo_envio_em: campaign.proximo_envio_em || null,
            estimativa_segundos: campaign.estimativa_segundos,
            limitado_cota_diaria: Boolean(campaign.limitado_cota_diaria),
            iniciado_em: campaign.iniciado_em,
            concluido_em: campaign.concluido_em || null,
            atualizado_em: campaign.atualizado_em
        };
    }

    _pushHistory(campaign) {
        const snapshot = this.serializeCampaign(campaign);
        if (!snapshot) return;
        const idx = this.history.findIndex(h => h.id === snapshot.id);
        if (idx >= 0) {
            this.history[idx] = snapshot;
        } else {
            this.history.unshift(snapshot);
            if (this.history.length > MAX_HISTORY_ITEMS) {
                this.history.length = MAX_HISTORY_ITEMS;
            }
        }
    }

    _clearSleepTimer() {
        if (this._activeTimer) {
            clearTimeout(this._activeTimer);
            this._activeTimer = null;
        }
        if (typeof this._wakeWaiter === 'function') {
            const wake = this._wakeWaiter;
            this._wakeWaiter = null;
            wake();
        }
    }

    async _interruptibleSleep(ms, sleepFn) {
        const duration = Math.max(0, Math.floor(Number(ms) || 0));
        if (duration <= 0) return;

        if (typeof sleepFn === 'function') {
            await sleepFn(duration);
            return;
        }

        await new Promise(resolve => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                this._activeTimer = null;
                this._wakeWaiter = null;
                resolve();
            };
            this._wakeWaiter = finish;
            this._activeTimer = setTimeout(finish, duration);
            if (typeof this._activeTimer.unref === 'function') {
                this._activeTimer.unref();
            }
        });
    }

    async _waitWhilePaused(campaign, waitCheckIntervalMs = 2000) {
        while (campaign && campaign.status === 'pausado') {
            await new Promise(resolve => {
                let done = false;
                const finish = () => {
                    if (done) return;
                    done = true;
                    this._activeTimer = null;
                    this._wakeWaiter = null;
                    resolve();
                };
                this._wakeWaiter = finish;
                this._activeTimer = setTimeout(finish, waitCheckIntervalMs);
                if (typeof this._activeTimer.unref === 'function') {
                    this._activeTimer.unref();
                }
            });
        }
    }

    enqueueCampaign({
        titulo,
        recipients,
        buildMessageFn,
        profileKey = 'seguro',
        personalizeGreeting = true,
        businessHoursOnly = false,
        sendFn,
        normalizePhoneFn,
        sleepFn,
        nowFn,
        profileOverride
    } = {}) {
        const now = this._getNow(nowFn);
        this.syncDailyCounter(now);

        if (this.activeCampaign && ['em_andamento', 'pausado'].includes(this.activeCampaign.status)) {
            const err = new Error('Já existe um disparo em massa ativo ou pausado. Pause/cancele ou aguarde a conclusão antes de iniciar outro.');
            err.statusCode = 409;
            throw err;
        }

        const quota = this.getQuota(now);
        if (quota.restantes_hoje <= 0) {
            const err = new Error(`Limite diário seguro (${this.dailyLimit} envios/dia) atingido. Aguarde a virada do dia para proteger o número.`);
            err.statusCode = 429;
            throw err;
        }

        const baseProfile = getProfileConfig(profileKey);
        const profile = profileOverride ? { ...baseProfile, ...profileOverride } : baseProfile;
        const prepared = prepareBulkItems(recipients, buildMessageFn, {
            personalizeGreeting: personalizeGreeting !== false,
            normalizePhoneFn
        });

        let queueItems = prepared.items;
        let ignorados = prepared.ignorados;
        let limitadoCotaDiaria = false;

        if (queueItems.length > quota.restantes_hoje) {
            ignorados += queueItems.length - quota.restantes_hoje;
            queueItems = queueItems.slice(0, quota.restantes_hoje);
            limitadoCotaDiaria = true;
        }

        if (queueItems.length === 0) {
            return {
                queued: false,
                campaign: null,
                ignorados,
                duplicados: prepared.duplicados,
                enviados: 0,
                falhas: 0,
                quota: this.getQuota(now)
            };
        }

        const startOutsideHours = Boolean(businessHoursOnly) && !isWithinBusinessHours(now);
        const campaign = {
            id: crypto.randomUUID ? crypto.randomUUID() : `bulk_${Date.now()}`,
            titulo: String(titulo || 'Comunicado em Massa').trim().slice(0, 120),
            perfil: profile.key,
            perfil_label: profile.label,
            status: startOutsideHours ? 'pausado' : 'em_andamento',
            motivo_pausa: startOutsideHours
                ? 'Fora do horário comercial seguro (08h às 21h). Clique em Retomar se desejar enviar mesmo assim.'
                : null,
            apenas_horario_comercial: Boolean(businessHoursOnly),
            personalizar_saudacao: personalizeGreeting !== false,
            total_alvo: Array.isArray(recipients) ? recipients.length : queueItems.length,
            total_fila: queueItems.length,
            enviados: 0,
            ignorados,
            duplicados: prepared.duplicados,
            falhas: 0,
            falhas_consecutivas: 0,
            enviados_no_lote_atual: 0,
            destinatario_atual: null,
            em_pausa_lote: false,
            proximo_envio_em: null,
            estimativa_segundos: estimateDurationSeconds(queueItems.length, profile.key),
            limitado_cota_diaria: limitadoCotaDiaria,
            iniciado_em: now.toISOString(),
            concluido_em: null,
            atualizado_em: now.toISOString(),
            _queue: queueItems,
            _cursor: 0,
            _forceAllowOutsideHours: false
        };

        this.activeCampaign = campaign;
        this._runtimeHooks = {
            profile,
            sendFn: typeof sendFn === 'function' ? sendFn : whatsappService.sendTextMessage.bind(whatsappService),
            sleepFn,
            nowFn
        };

        this._runningPromise = this._runLoop(campaign, this._runtimeHooks).catch(err => {
            console.error('[WhatsAppBulkQueue] Erro inesperado no loop da fila:', err);
            if (this.activeCampaign && this.activeCampaign.id === campaign.id) {
                this.activeCampaign.status = 'pausado';
                this.activeCampaign.motivo_pausa = 'Pausa automática por falha interna na fila de envio.';
                this.activeCampaign.atualizado_em = new Date().toISOString();
                this._pushHistory(this.activeCampaign);
            }
        });

        return {
            queued: true,
            campaign: this.serializeCampaign(campaign),
            quota: this.getQuota(now)
        };
    }

    async _runLoop(campaign, hooks) {
        const { profile, sendFn, sleepFn, nowFn } = hooks;

        while (campaign._cursor < campaign._queue.length) {
            if (campaign.status === 'cancelado') break;

            if (campaign.status === 'pausado') {
                campaign.destinatario_atual = null;
                campaign.proximo_envio_em = null;
                campaign.em_pausa_lote = false;
                await this._waitWhilePaused(campaign);
                if (campaign.status === 'cancelado') break;
                continue;
            }

            const nowBefore = this._getNow(nowFn);
            this.syncDailyCounter(nowBefore);

            if (campaign.apenas_horario_comercial && !campaign._forceAllowOutsideHours && !isWithinBusinessHours(nowBefore)) {
                campaign.status = 'pausado';
                campaign.motivo_pausa = 'Pausado automaticamente fora do horário comercial seguro (08h às 21h).';
                campaign.destinatario_atual = null;
                campaign.proximo_envio_em = null;
                campaign.atualizado_em = nowBefore.toISOString();
                this._pushHistory(campaign);
                continue;
            }

            if (this.dailySentCount >= this.dailyLimit) {
                campaign.status = 'pausado';
                campaign.motivo_pausa = `Limite diário seguro (${this.dailyLimit} envios/dia) atingido. Retome amanhã para continuar com segurança.`;
                campaign.destinatario_atual = null;
                campaign.proximo_envio_em = null;
                campaign.atualizado_em = nowBefore.toISOString();
                this._pushHistory(campaign);
                continue;
            }

            const item = campaign._queue[campaign._cursor];
            campaign.destinatario_atual = item.nome;
            campaign.atualizado_em = nowBefore.toISOString();

            let result;
            try {
                result = await sendFn(item.telefone, item.texto, 'manual_massa', {
                    simulateTyping: Boolean(profile.simulateTyping),
                    skipGlobalGap: true
                });
            } catch (err) {
                result = { success: false, error: err?.message || 'Erro de envio' };
            }

            const nowAfter = this._getNow(nowFn);
            campaign.atualizado_em = nowAfter.toISOString();

            const reasonLower = String(result?.reason || result?.error || '').toLowerCase();
            if (!result?.success && result?.skipped && reasonLower.includes('não conectado')) {
                campaign.status = 'pausado';
                campaign.motivo_pausa = 'WhatsApp desconectado. Reconecte o QR Code e clique em Retomar.';
                campaign.destinatario_atual = null;
                campaign.proximo_envio_em = null;
                campaign.em_pausa_lote = false;
                this._pushHistory(campaign);
                continue;
            }

            campaign._cursor++;

            if (result?.success) {
                campaign.enviados++;
                campaign.falhas_consecutivas = 0;
                campaign.enviados_no_lote_atual++;
                this.dailySentCount++;
            } else if (result?.skipped) {
                campaign.ignorados++;
            } else {
                campaign.falhas++;
                campaign.falhas_consecutivas++;
                if (campaign.falhas_consecutivas >= MAX_CONSECUTIVE_FAILURES && campaign._cursor < campaign._queue.length) {
                    campaign.status = 'pausado';
                    campaign.motivo_pausa = `Pausa automática de segurança após ${MAX_CONSECUTIVE_FAILURES} falhas consecutivas. Verifique a conexão do WhatsApp antes de retomar.`;
                    campaign.destinatario_atual = null;
                    campaign.proximo_envio_em = null;
                    campaign.em_pausa_lote = false;
                    this._pushHistory(campaign);
                    continue;
                }
            }

            if (campaign._cursor >= campaign._queue.length || campaign.status !== 'em_andamento') {
                continue;
            }

            let delayMs;
            if (profile.batchSize > 0 && campaign.enviados_no_lote_atual >= profile.batchSize) {
                campaign.enviados_no_lote_atual = 0;
                campaign.em_pausa_lote = true;
                delayMs = pickRandomDelayMs(profile.batchRestMinMs, profile.batchRestMaxMs);
            } else {
                campaign.em_pausa_lote = false;
                delayMs = pickRandomDelayMs(profile.minDelayMs, profile.maxDelayMs);
            }

            campaign.destinatario_atual = null;
            campaign.proximo_envio_em = new Date(nowAfter.getTime() + delayMs).toISOString();
            campaign.atualizado_em = nowAfter.toISOString();

            await this._interruptibleSleep(delayMs, sleepFn);

            campaign.proximo_envio_em = null;
            campaign.em_pausa_lote = false;
        }

        const nowEnd = this._getNow(nowFn);
        campaign.destinatario_atual = null;
        campaign.proximo_envio_em = null;
        campaign.em_pausa_lote = false;
        if (campaign.status !== 'cancelado') {
            campaign.status = 'concluido';
        }
        campaign.concluido_em = campaign.concluido_em || nowEnd.toISOString();
        campaign.atualizado_em = nowEnd.toISOString();
        this._pushHistory(campaign);
    }

    pause(reason = 'Pausado manualmente pelo administrador.') {
        if (!this.activeCampaign || this.activeCampaign.status !== 'em_andamento') {
            return null;
        }
        this.activeCampaign.status = 'pausado';
        this.activeCampaign.motivo_pausa = reason;
        this.activeCampaign.proximo_envio_em = null;
        this.activeCampaign.em_pausa_lote = false;
        this.activeCampaign.atualizado_em = new Date().toISOString();
        this._clearSleepTimer();
        this._pushHistory(this.activeCampaign);
        return this.serializeCampaign(this.activeCampaign);
    }

    resume() {
        if (!this.activeCampaign || this.activeCampaign.status !== 'pausado') {
            return null;
        }
        this.activeCampaign.status = 'em_andamento';
        this.activeCampaign.motivo_pausa = null;
        this.activeCampaign.falhas_consecutivas = 0;
        this.activeCampaign._forceAllowOutsideHours = true;
        this.activeCampaign.atualizado_em = new Date().toISOString();
        this._clearSleepTimer();
        this._pushHistory(this.activeCampaign);
        return this.serializeCampaign(this.activeCampaign);
    }

    cancel() {
        if (!this.activeCampaign || !['em_andamento', 'pausado'].includes(this.activeCampaign.status)) {
            return null;
        }
        const now = new Date().toISOString();
        this.activeCampaign.status = 'cancelado';
        this.activeCampaign.motivo_pausa = 'Cancelado pelo administrador.';
        this.activeCampaign.destinatario_atual = null;
        this.activeCampaign.proximo_envio_em = null;
        this.activeCampaign.em_pausa_lote = false;
        this.activeCampaign.concluido_em = now;
        this.activeCampaign.atualizado_em = now;
        this._clearSleepTimer();
        this._pushHistory(this.activeCampaign);
        return this.serializeCampaign(this.activeCampaign);
    }

    getStatus() {
        return {
            active: this.serializeCampaign(this.activeCampaign),
            history: [...this.history],
            quota: this.getQuota(),
            profiles: BULK_PROFILES
        };
    }

    async resetForTests() {
        if (this.activeCampaign && ['em_andamento', 'pausado'].includes(this.activeCampaign.status)) {
            this.activeCampaign.status = 'cancelado';
        }
        this._clearSleepTimer();
        if (this._runningPromise) {
            try {
                await this._runningPromise;
            } catch {
                // ignore
            }
        }
        this.activeCampaign = null;
        this.history = [];
        this.dailyLimit = DEFAULT_DAILY_BULK_LIMIT;
        this.dailyKey = getBahiaDateKey();
        this.dailySentCount = 0;
        this._runningPromise = null;
        this._runtimeHooks = null;
    }
}

const whatsappBulkQueueService = new WhatsAppBulkQueueService();

module.exports = {
    BULK_PROFILES,
    DEFAULT_DAILY_BULK_LIMIT,
    MAX_CONSECUTIVE_FAILURES,
    getProfileConfig,
    pickRandomDelayMs,
    getBahiaDateKey,
    isWithinBusinessHours,
    personalizeBulkText,
    prepareBulkItems,
    estimateDurationSeconds,
    WhatsAppBulkQueueService,
    whatsappBulkQueueService
};
