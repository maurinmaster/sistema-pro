// Módulo de Configurações Centralizadas de Mensagens & Notificações (Admin)
const MensagensConfigModule = {
    config: null,
    catalog: [],
    manualPresets: [],
    filterPublico: 'todos',
    filterCategoria: 'todas',
    filterBusca: '',
    expandedKeys: new Set(),
    hasUnsavedChanges: false,
    logsPage: 1,
    logsLimit: 15,
    logsPagination: { page: 1, limit: 15, total: 0, total_pages: 1, has_prev: false, has_next: false, from: 0, to: 0 },
    waQueuePollTimer: null,
    waQueueState: null,
    initialized: false,

    init() {
        if (this.initialized) return;
        this.bindEvents();
        this.initialized = true;
    },

    markDirty(isDirty = true) {
        this.hasUnsavedChanges = Boolean(isDirty);
        const bar = document.getElementById('msg-dirty-save-bar');
        if (bar) bar.style.display = this.hasUnsavedChanges ? 'flex' : 'none';
    },

    bindEvents() {
        document.getElementById('btn-msg-salvar-config')?.addEventListener('click', () => this.saveConfig());
        document.getElementById('btn-msg-salvar-config-geral')?.addEventListener('click', () => this.saveConfig());
        document.getElementById('btn-msg-salvar-dirty')?.addEventListener('click', () => this.saveConfig());
        document.getElementById('btn-msg-descartar-alteracoes')?.addEventListener('click', () => this.loadAll());
        document.getElementById('btn-msg-restaurar-tudo')?.addEventListener('click', () => this.restoreDefaults(null));
        document.getElementById('btn-msg-abrir-whatsapp')?.addEventListener('click', () => {
            if (window.AlunosModule) AlunosModule.openWhatsAppModal();
        });

        // Abas internas
        document.getElementById('btn-tab-msg-servicos')?.addEventListener('click', () => this.switchTab('servicos'));
        document.getElementById('btn-tab-msg-manual')?.addEventListener('click', () => this.switchTab('manual'));
        document.getElementById('btn-tab-msg-logs')?.addEventListener('click', () => this.switchTab('logs'));
        document.getElementById('btn-tab-msg-geral')?.addEventListener('click', () => this.switchTab('geral'));

        // Atalho no card de Alerta de Faltas para abrir direto a configuração de X dias
        document.getElementById('msg-kpi-faltas-card')?.addEventListener('click', () => {
            this.jumpToServiceRule('alerta_faltas_consecutivas');
        });

        // Botão Expandir / Recolher Todos os textos
        document.getElementById('btn-msg-toggle-all-cards')?.addEventListener('click', () => {
            const visible = this.getFilteredCatalog();
            const allExpanded = visible.length > 0 && visible.every(ev => this.expandedKeys.has(ev.key));
            if (allExpanded) {
                visible.forEach(ev => this.expandedKeys.delete(ev.key));
            } else {
                visible.forEach(ev => this.expandedKeys.add(ev.key));
            }
            this.renderServicesList();
        });

        // Filtros de serviços (público e categoria)
        document.getElementById('msg-filtro-publico-bar')?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-msg-filter]');
            if (!btn) return;
            this.filterPublico = btn.getAttribute('data-msg-filter') || 'todos';
            document.querySelectorAll('#msg-filtro-publico-bar [data-msg-filter]').forEach(el => {
                el.className = el === btn ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
            });
            this.renderServicesList();
        });

        document.getElementById('msg-filtro-categoria-bar')?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-msg-cat]');
            if (!btn) return;
            this.filterCategoria = btn.getAttribute('data-msg-cat') || 'todas';
            this.renderCategoryFilters();
            this.renderServicesList();
        });

        document.getElementById('msg-filtro-busca')?.addEventListener('input', (e) => {
            this.filterBusca = (e.target.value || '').trim().toLowerCase();
            this.renderServicesList();
        });

        // Atualização ao vivo das configurações globais em memória
        document.getElementById('msg-cfg-portal-url')?.addEventListener('input', (e) => {
            if (this.config) this.config.portal_url = e.target.value;
            this.updateAllServicePreviews();
            this.updateManualPreview();
            this.markDirty(true);
        });
        document.getElementById('msg-cfg-incluir-link')?.addEventListener('change', (e) => {
            if (this.config) this.config.incluir_link_padrao = e.target.checked;
            this.updateAllServicePreviews();
            this.markDirty(true);
        });
        document.getElementById('msg-cfg-admin-whatsapp')?.addEventListener('input', (e) => {
            if (this.config) this.config.admin_whatsapp = e.target.value;
            this.markDirty(true);
        });
        document.getElementById('msg-cfg-admin-email')?.addEventListener('input', (e) => {
            if (this.config) this.config.admin_email = e.target.value;
            this.markDirty(true);
        });

        // Delegação de eventos para lista de serviços
        const listEl = document.getElementById('lista-servicos-mensagens');
        if (listEl) {
            listEl.addEventListener('change', (e) => {
                const key = e.target.getAttribute('data-event-key');
                const field = e.target.getAttribute('data-field');
                if (!key || !field || !this.config?.regras?.[key]) return;
                if (e.target.type === 'checkbox') {
                    this.config.regras[key][field] = e.target.checked;
                    const pill = e.target.closest('.msg-toggle-pill');
                    if (pill) pill.classList.toggle('is-checked', e.target.checked);
                    this.syncRuleStatusVisual(key);
                    this.updateServicesSummary();
                    this.updateServiceCardPreview(key);
                    this.markDirty(true);
                } else if (e.target.type === 'number') {
                    const min = Number(e.target.min || 1);
                    const max = Number(e.target.max || 90);
                    const val = Math.min(max, Math.max(min, parseInt(e.target.value, 10) || min));
                    e.target.value = String(val);
                    this.config.regras[key][field] = val;
                    this.updateServicesSummary();
                    this.markDirty(true);
                }
            });

            listEl.addEventListener('input', (e) => {
                const key = e.target.getAttribute('data-event-key');
                const field = e.target.getAttribute('data-field');
                if (!key || !field || !this.config?.regras?.[key]) return;
                if (e.target.type === 'number') {
                    const parsed = parseInt(e.target.value, 10);
                    if (!Number.isNaN(parsed) && parsed > 0) {
                        this.config.regras[key][field] = parsed;
                        this.updateServicesSummary();
                        this.markDirty(true);
                    }
                    return;
                }
                this.config.regras[key][field] = e.target.value;
                this.updateServiceCardPreview(key);
                this.markDirty(true);
            });

            listEl.addEventListener('click', (e) => {
                const expandBtn = e.target.closest('[data-toggle-expand]');
                if (expandBtn) {
                    const key = expandBtn.getAttribute('data-toggle-expand');
                    if (key) {
                        if (this.expandedKeys.has(key)) this.expandedKeys.delete(key);
                        else this.expandedKeys.add(key);
                        this.renderServicesList();
                    }
                    return;
                }

                const runAbsenceBtn = e.target.closest('[data-run-absence-check]');
                if (runAbsenceBtn) {
                    this.runAutomaticAbsenceCheck(runAbsenceBtn);
                    return;
                }

                const varBtn = e.target.closest('[data-insert-var]');
                if (varBtn) {
                    const key = varBtn.getAttribute('data-event-key');
                    const targetField = varBtn.getAttribute('data-target-field');
                    const varToken = varBtn.getAttribute('data-insert-var');
                    const textarea = listEl.querySelector(`textarea[data-event-key="${key}"][data-field="${targetField}"]`);
                    if (textarea && varToken) {
                        this.insertAtCursor(textarea, varToken);
                        if (this.config?.regras?.[key]) {
                            this.config.regras[key][targetField] = textarea.value;
                            this.updateServiceCardPreview(key);
                            this.markDirty(true);
                        }
                    }
                    return;
                }

                const resetBtn = e.target.closest('[data-reset-event]');
                if (resetBtn) {
                    const key = resetBtn.getAttribute('data-reset-event');
                    if (key) this.restoreDefaults(key);
                }
            });
        }

        // Eventos da aba de envio manual
        document.getElementById('msg-manual-preset')?.addEventListener('change', () => this.applyManualPreset());
        document.getElementById('msg-manual-destino')?.addEventListener('change', (e) => {
            const val = e.target.value;
            const alunoWrap = document.getElementById('msg-manual-aluno-wrap');
            const portalWrap = document.getElementById('msg-manual-portal-wrap');
            if (alunoWrap) alunoWrap.style.display = val === 'aluno' ? 'block' : 'none';
            if (portalWrap) {
                portalWrap.style.display = ['todos_alunos', 'alunos_ativos', 'todos_alunos_geral'].includes(val) ? 'flex' : 'none';
            }
            this.updateManualDestinoCount();
            this.updateAntiBanVisibility();
        });
        document.getElementById('msg-manual-wa')?.addEventListener('change', () => this.updateAntiBanVisibility());
        document.getElementById('btn-wa-queue-pause')?.addEventListener('click', () => this.controlWaQueue('pausar'));
        document.getElementById('btn-wa-queue-resume')?.addEventListener('click', () => this.controlWaQueue('retomar'));
        document.getElementById('btn-wa-queue-cancel')?.addEventListener('click', () => this.controlWaQueue('cancelar'));
        document.getElementById('msg-manual-texto')?.addEventListener('input', () => this.updateManualPreview());
        document.getElementById('msg-manual-incluir-link')?.addEventListener('change', () => this.updateManualPreview());
        document.getElementById('btn-msg-manual-inserir-link')?.addEventListener('click', () => {
            const textarea = document.getElementById('msg-manual-texto');
            if (textarea) {
                this.insertAtCursor(textarea, '{link}');
                this.updateManualPreview();
            }
        });
        document.getElementById('form-msg-manual')?.addEventListener('submit', (e) => {
            e.preventDefault();
            this.submitManualMessage();
        });

        // Eventos da aba de Log de Envios e Cadastros Pendentes
        document.getElementById('btn-msg-recarregar-logs')?.addEventListener('click', () => this.loadLogsAndPendentes());
        document.getElementById('msg-logs-canal')?.addEventListener('change', () => {
            this.logsPage = 1;
            this.loadLogs();
        });
        document.getElementById('msg-logs-status')?.addEventListener('change', () => {
            this.logsPage = 1;
            this.loadLogs();
        });

        let logSearchTimer = null;
        document.getElementById('msg-logs-busca')?.addEventListener('input', () => {
            clearTimeout(logSearchTimer);
            logSearchTimer = setTimeout(() => {
                this.logsPage = 1;
                this.loadLogs();
            }, 250);
        });

        document.getElementById('msg-logs-per-page')?.addEventListener('change', (e) => {
            this.logsLimit = Number(e.target.value) || 15;
            this.logsPage = 1;
            this.loadLogs();
        });
        document.getElementById('btn-msg-logs-prev')?.addEventListener('click', () => {
            if (this.logsPage > 1) {
                this.logsPage--;
                this.loadLogs();
            }
        });
        document.getElementById('btn-msg-logs-next')?.addEventListener('click', () => {
            const maxPages = Number(this.logsPagination?.total_pages || 1);
            if (this.logsPage < maxPages) {
                this.logsPage++;
                this.loadLogs();
            }
        });
        document.getElementById('msg-logs-page-numbers')?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-logs-page]');
            if (!btn) return;
            const targetPage = Number(btn.getAttribute('data-logs-page'));
            if (targetPage >= 1 && targetPage !== this.logsPage) {
                this.logsPage = targetPage;
                this.loadLogs();
            }
        });

        let pendSearchTimer = null;
        document.getElementById('msg-pendentes-busca')?.addEventListener('input', () => {
            clearTimeout(pendSearchTimer);
            pendSearchTimer = setTimeout(() => this.loadPendentes(), 250);
        });

        document.getElementById('lista-cadastros-pendentes')?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-pendente-action]');
            if (!btn) return;
            const action = btn.getAttribute('data-pendente-action');
            const usuarioId = Number(btn.getAttribute('data-usuario-id'));
            if (!usuarioId) return;

            if (action === 'reenviar') {
                this.reenviarCodigoPendente(usuarioId, btn);
            } else if (action === 'corrigir') {
                const emailAtual = btn.getAttribute('data-email-atual') || '';
                this.corrigirEmailPendente(usuarioId, emailAtual);
            } else if (action === 'ativar') {
                this.ativarContaPendente(usuarioId, btn);
            }
        });
    },

    switchTab(tab) {
        const isServicos = tab === 'servicos';
        const isManual = tab === 'manual';
        const isLogs = tab === 'logs';
        const isGeral = tab === 'geral';

        const btnServ = document.getElementById('btn-tab-msg-servicos');
        const btnMan = document.getElementById('btn-tab-msg-manual');
        const btnLogs = document.getElementById('btn-tab-msg-logs');
        const btnGeral = document.getElementById('btn-tab-msg-geral');
        const paneServ = document.getElementById('tab-msg-servicos');
        const paneMan = document.getElementById('tab-msg-manual');
        const paneLogs = document.getElementById('tab-msg-logs');
        const paneGeral = document.getElementById('tab-msg-geral');

        if (btnServ) btnServ.classList.toggle('active', isServicos);
        if (btnMan) btnMan.classList.toggle('active', isManual);
        if (btnLogs) btnLogs.classList.toggle('active', isLogs);
        if (btnGeral) btnGeral.classList.toggle('active', isGeral);

        if (paneServ) paneServ.style.display = isServicos ? 'block' : 'none';
        if (paneMan) paneMan.style.display = isManual ? 'block' : 'none';
        if (paneLogs) paneLogs.style.display = isLogs ? 'block' : 'none';
        if (paneGeral) paneGeral.style.display = isGeral ? 'block' : 'none';

        if (isManual) {
            this.loadManualAlunos();
            this.updateManualPreview();
            this.updateAntiBanVisibility();
            this.loadWaQueueStatus();
        } else {
            this.stopWaQueuePolling();
            if (isLogs) {
                this.loadLogsAndPendentes();
            }
        }
    },

    jumpToServiceRule(eventKey) {
        if (!eventKey) return;
        this.switchTab('servicos');
        this.filterPublico = 'todos';
        this.filterCategoria = 'todas';
        this.filterBusca = '';
        const buscaEl = document.getElementById('msg-filtro-busca');
        if (buscaEl) buscaEl.value = '';
        document.querySelectorAll('#msg-filtro-publico-bar [data-msg-filter]').forEach(el => {
            el.className = el.getAttribute('data-msg-filter') === 'todos' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
        });
        this.expandedKeys.add(eventKey);
        this.renderCategoryFilters();
        this.renderServicesList();
        setTimeout(() => {
            const card = document.querySelector(`.msg-rule-card[data-rule-card="${eventKey}"]`);
            if (card && typeof card.scrollIntoView === 'function') {
                card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }, 60);
    },

    insertAtCursor(textarea, token) {
        const start = textarea.selectionStart ?? textarea.value.length;
        const end = textarea.selectionEnd ?? textarea.value.length;
        const before = textarea.value.slice(0, start);
        const after = textarea.value.slice(end);
        textarea.value = `${before}${token}${after}`;
        textarea.focus();
        const nextPos = start + token.length;
        textarea.setSelectionRange(nextPos, nextPos);
    },

    async loadAll() {
        this.refreshWaSummary();
        try {
            const res = await API.get('/mensagens-config');
            if (!res?.success || !res.data) {
                throw new Error(res?.error || 'Falha ao carregar configurações de mensagens.');
            }
            this.config = res.data.config;
            this.catalog = Array.isArray(res.data.catalog) ? res.data.catalog : [];
            this.manualPresets = Array.isArray(res.data.manualPresets) ? res.data.manualPresets : [];

            this.fillGeneralFields();
            this.renderCategoryFilters();
            this.updateServicesSummary();
            this.renderServicesList();
            this.populateManualPresets();
            this.loadManualAlunos();
            this.loadPendentes();
            this.updateAntiBanVisibility();
            this.loadWaQueueStatus();
            this.markDirty(false);
        } catch (err) {
            UI.showToast(err.message || 'Erro ao carregar configurações de mensagens.', 'error');
        }
    },

    async refreshWaSummary(fromRetry = false) {
        const badge = document.getElementById('msg-page-wa-status');
        if (!badge) return;
        try {
            const res = await API.get('/whatsapp/status');
            const st = res?.data?.status || 'disconnected';
            if (st === 'connected') {
                const phone = res.data.connectedPhone ? ` (+${res.data.connectedPhone})` : '';
                badge.textContent = `WhatsApp: Conectado${phone}`;
                badge.style.background = 'rgba(34, 197, 94, 0.16)';
                badge.style.color = '#4ade80';
            } else if (st === 'connecting') {
                badge.textContent = 'WhatsApp: Reconectando...';
                badge.style.background = 'rgba(56, 189, 248, 0.16)';
                badge.style.color = '#38bdf8';
                if (!fromRetry) {
                    setTimeout(() => this.refreshWaSummary(true), 3500);
                }
            } else if (st === 'qr') {
                badge.textContent = 'WhatsApp: Aguardando QR Code';
                badge.style.background = 'rgba(245, 158, 11, 0.16)';
                badge.style.color = '#fbbf24';
            } else {
                badge.textContent = 'WhatsApp: Desconectado';
                badge.style.background = 'rgba(239, 68, 68, 0.14)';
                badge.style.color = '#fca5a5';
            }
        } catch {
            badge.textContent = 'WhatsApp: Indisponível';
            badge.style.background = 'rgba(148, 163, 184, 0.14)';
            badge.style.color = '#94a3b8';
        }
    },

    fillGeneralFields() {
        if (!this.config) return;
        const urlEl = document.getElementById('msg-cfg-portal-url');
        const linkEl = document.getElementById('msg-cfg-incluir-link');
        const waEl = document.getElementById('msg-cfg-admin-whatsapp');
        const mailEl = document.getElementById('msg-cfg-admin-email');

        if (urlEl) urlEl.value = this.config.portal_url || 'https://gestor.procombate.com';
        if (linkEl) linkEl.checked = Boolean(this.config.incluir_link_padrao);
        if (waEl) waEl.value = this.config.admin_whatsapp || '';
        if (mailEl) mailEl.value = this.config.admin_email || '';
    },

    getSamplePortalUrl() {
        const raw = document.getElementById('msg-cfg-portal-url')?.value?.trim() || this.config?.portal_url || 'https://gestor.procombate.com';
        return /^https?:\/\/[^\s<>"']+$/i.test(raw) ? raw.replace(/\/+$/, '') : 'https://gestor.procombate.com';
    },

    renderSamplePreview(template, includeLink) {
        const samples = {
            nome: 'Lucas',
            email: 'lucas@procombate.com',
            telefone: '(11) 99999-8888',
            dia_vencimento: '10',
            status: 'Ativo',
            detalhe: 'Atualizado pela academia',
            valor: 'R$ 150,00',
            metodo: 'PIX',
            percentual: '92',
            minimo: '70',
            observacoes: 'Excelente evolução técnica!',
            clinch: '9.0',
            socos: '8.5',
            chutes: '9.0',
            postura: '9.5',
            graduacao: 'Prajied Amarelo',
            evento: 'Exame de Graduação 2026',
            data: '12/12/2026',
            horario: '17:00',
            local: 'PRO COMBATE',
            motivo: 'Viagem na data do evento',
            conquista: '🥊 Primeira Luta',
            categoria: 'Lutas',
            descricao: 'Realizou sua primeira luta oficial representando a equipe.',
            professor: 'Prof. Mauro',
            faltas: '6',
            dias_sem_treinar: '10',
            ultimo_checkin: '28/11/2026'
        };

        let text = String(template || '');
        const portalUrl = this.getSamplePortalUrl();
        for (const [k, v] of Object.entries(samples)) {
            text = text.split(`{${k}}`).join(v);
        }

        const hasPlaceholder = text.includes('{link}');
        if (includeLink) {
            text = hasPlaceholder
                ? text.split('{link}').join(portalUrl)
                : `${text.trimEnd()}\n\n🔗 Acesse o sistema: ${portalUrl}`;
        } else {
            text = text.split('{link}').join('');
        }

        return text.replace(/\n{3,}/g, '\n\n').trim();
    },

    updateServiceCardPreview(key) {
        const ev = this.catalog.find(item => item.key === key);
        const rule = this.config?.regras?.[key];
        if (!ev || !rule) return;

        const includeLinkGlobal = document.getElementById('msg-cfg-incluir-link')?.checked !== false;
        const includeLink = Boolean(includeLinkGlobal && rule.incluir_link);

        const prevAlunoEl = document.getElementById(`msg-prev-aluno-${key}`);
        if (prevAlunoEl) {
            prevAlunoEl.textContent = this.renderSamplePreview(rule.mensagem_aluno, includeLink);
        }
        const prevAdminEl = document.getElementById(`msg-prev-admin-${key}`);
        if (prevAdminEl) {
            prevAdminEl.textContent = this.renderSamplePreview(rule.mensagem_admin, includeLink);
        }
    },

    updateAllServicePreviews() {
        for (const ev of this.catalog) {
            this.updateServiceCardPreview(ev.key);
        }
    },

    getFilteredCatalog() {
        const categoryPriority = {
            'Frequência & Retenção': 1,
            'Financeiro': 2,
            'Cadastro & Acesso': 3,
            'Matrículas & Status': 4,
            'Avaliações & Evolução': 5,
            'Exames de Graduação': 6
        };

        return [...(this.catalog || [])]
            .sort((a, b) => (categoryPriority[a.categoria] || 99) - (categoryPriority[b.categoria] || 99))
            .filter(ev => {
                if (this.filterPublico === 'aluno' && !ev.supportsAluno) return false;
                if (this.filterPublico === 'admin' && !ev.supportsAdmin) return false;
                if (this.filterCategoria !== 'todas' && ev.categoria !== this.filterCategoria) return false;
                if (this.filterBusca) {
                    const hay = `${ev.titulo} ${ev.categoria} ${ev.descricao}`.toLowerCase();
                    if (!hay.includes(this.filterBusca)) return false;
                }
                return true;
            });
    },

    renderCategoryFilters() {
        const bar = document.getElementById('msg-filtro-categoria-bar');
        if (!bar) return;

        const categoryPriority = {
            'Frequência & Retenção': 1,
            'Financeiro': 2,
            'Cadastro & Acesso': 3,
            'Matrículas & Status': 4,
            'Avaliações & Evolução': 5,
            'Exames de Graduação': 6
        };
        const cats = Array.from(new Set((this.catalog || []).map(ev => ev.categoria).filter(Boolean)))
            .sort((a, b) => (categoryPriority[a] || 99) - (categoryPriority[b] || 99));

        bar.innerHTML = [
            `<button type="button" class="btn ${this.filterCategoria === 'todas' ? 'btn-primary' : 'btn-secondary'} btn-sm" data-msg-cat="todas" style="font-size: 11.5px; padding: 4px 10px;">Todas Categorias</button>`,
            ...cats.map(cat => `
                <button type="button" class="btn ${this.filterCategoria === cat ? 'btn-primary' : 'btn-secondary'} btn-sm" data-msg-cat="${UI.escapeHtml(cat)}" style="font-size: 11.5px; padding: 4px 10px;">
                    ${UI.escapeHtml(cat)}
                </button>
            `)
        ].join('');
    },

    isRuleActive(ev, rule) {
        if (!rule) return false;
        if (ev.supportsScheduleConfig && !rule.ativo) return false;
        return Boolean(rule.aluno_whatsapp || rule.aluno_email || rule.admin_whatsapp || rule.admin_email);
    },

    syncRuleStatusVisual(key) {
        const ev = this.catalog.find(item => item.key === key);
        const rule = this.config?.regras?.[key];
        const card = document.querySelector(`.msg-rule-card[data-rule-card="${key}"]`);
        if (!ev || !rule || !card) return;
        const active = this.isRuleActive(ev, rule);
        card.classList.toggle('is-inactive', !active);
        const dot = card.querySelector('.msg-status-dot');
        if (dot) dot.classList.toggle('is-on', active);
    },

    updateServicesSummary() {
        const total = (this.catalog || []).length;
        let ativas = 0;
        let waAtivas = 0;
        let emailAtivas = 0;

        for (const ev of (this.catalog || [])) {
            const rule = this.config?.regras?.[ev.key] || ev.defaults;
            if (this.isRuleActive(ev, rule)) ativas++;
            if (rule.aluno_whatsapp || rule.admin_whatsapp) waAtivas++;
            if (rule.aluno_email || rule.admin_email) emailAtivas++;
        }

        const elAtivas = document.getElementById('msg-kpi-regras-ativas');
        const elWa = document.getElementById('msg-kpi-wa-ativas');
        const elMail = document.getElementById('msg-kpi-email-ativas');
        const elFaltas = document.getElementById('msg-kpi-faltas-status');

        if (elAtivas) elAtivas.textContent = `${ativas} / ${total}`;
        if (elWa) elWa.textContent = String(waAtivas);
        if (elMail) elMail.textContent = String(emailAtivas);
        if (elFaltas) {
            const fRule = this.config?.regras?.alerta_faltas_consecutivas;
            if (fRule && fRule.ativo) {
                elFaltas.innerHTML = `<span style="color: #4ade80;">Ativo (${Number(fRule.dias_sem_treino || 7)}+ dias)</span>`;
            } else {
                elFaltas.innerHTML = `<span style="color: #fbbf24;">Desativado • Clique p/ configurar</span>`;
            }
        }
    },

    renderServicesList() {
        const container = document.getElementById('lista-servicos-mensagens');
        if (!container || !this.config) return;

        const filtered = this.getFilteredCatalog();

        const toggleAllBtn = document.getElementById('btn-msg-toggle-all-cards');
        if (toggleAllBtn) {
            const allExpanded = filtered.length > 0 && filtered.every(ev => this.expandedKeys.has(ev.key));
            toggleAllBtn.textContent = allExpanded ? '▲ Recolher Textos' : '✏️ Expandir Textos';
        }

        if (filtered.length === 0) {
            container.innerHTML = `<div class="card" style="padding: 28px; text-align: center; color: var(--text-muted);">Nenhum serviço encontrado para o filtro selecionado.</div>`;
            return;
        }

        const includeLinkGlobal = Boolean(this.config.incluir_link_padrao);

        container.innerHTML = filtered.map(ev => {
            const rule = this.config.regras?.[ev.key] || ev.defaults;
            const keySafe = UI.escapeHtml(ev.key);
            const includeLink = Boolean(includeLinkGlobal && rule.incluir_link);
            const isExpanded = this.expandedKeys.has(ev.key);
            const isActive = this.isRuleActive(ev, rule);

            const varChips = (ev.variaveis || []).map(v => `
                <button type="button" class="btn btn-secondary btn-sm"
                    data-event-key="${keySafe}"
                    data-target-field="${ev.supportsAluno ? 'mensagem_aluno' : 'mensagem_admin'}"
                    data-insert-var="${UI.escapeHtml(v)}"
                    style="padding: 2px 8px; font-size: 11px; font-family: monospace;">
                    ${UI.escapeHtml(v)}
                </button>
            `).join('');

            const inlineScheduleBadge = ev.supportsScheduleConfig ? `
                <label class="msg-toggle-pill is-link ${rule.ativo ? 'is-checked' : ''}" title="Ativar/desativar verificação automática">
                    <input type="checkbox" data-event-key="${keySafe}" data-field="ativo" ${rule.ativo ? 'checked' : ''}>
                    <span>Auto (${Number(rule.dias_sem_treino || 7)}d)</span>
                </label>
            ` : '';

            const inlineAlunoGroup = ev.supportsAluno ? `
                <div class="msg-channel-group">
                    <span class="msg-channel-group-label">Aluno</span>
                    <label class="msg-toggle-pill is-wa ${rule.aluno_whatsapp ? 'is-checked' : ''}" title="Enviar WhatsApp para o aluno">
                        <input type="checkbox" data-event-key="${keySafe}" data-field="aluno_whatsapp" ${rule.aluno_whatsapp ? 'checked' : ''}>
                        <span>WA</span>
                    </label>
                    <label class="msg-toggle-pill is-email ${rule.aluno_email ? 'is-checked' : ''}" title="Enviar E-mail para o aluno">
                        <input type="checkbox" data-event-key="${keySafe}" data-field="aluno_email" ${rule.aluno_email ? 'checked' : ''}>
                        <span>E-mail</span>
                    </label>
                </div>
            ` : '';

            const inlineAdminGroup = ev.supportsAdmin ? `
                <div class="msg-channel-group">
                    <span class="msg-channel-group-label">Admin</span>
                    <label class="msg-toggle-pill is-admin ${rule.admin_whatsapp ? 'is-checked' : ''}" title="Alertar Admin no WhatsApp">
                        <input type="checkbox" data-event-key="${keySafe}" data-field="admin_whatsapp" ${rule.admin_whatsapp ? 'checked' : ''}>
                        <span>WA</span>
                    </label>
                    <label class="msg-toggle-pill is-email ${rule.admin_email ? 'is-checked' : ''}" title="Alertar Admin por E-mail">
                        <input type="checkbox" data-event-key="${keySafe}" data-field="admin_email" ${rule.admin_email ? 'checked' : ''}>
                        <span>E-mail</span>
                    </label>
                </div>
            ` : '';

            const alunoPanelHtml = ev.supportsAluno ? `
                <div style="background: rgba(255,255,255,0.025); border: 1px solid rgba(255,255,255,0.07); border-radius: 10px; padding: 14px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 10px;">
                        <strong style="font-size: 13px; color: #4ade80;">Mensagem para o Aluno</strong>
                        <span style="font-size: 11px; color: var(--text-muted);">Editável para WhatsApp e E-mail</span>
                    </div>
                    <textarea class="form-input" rows="4" data-event-key="${keySafe}" data-field="mensagem_aluno" maxlength="2500" style="font-size: 13px; line-height: 1.45; resize: vertical;">${UI.escapeHtml(rule.mensagem_aluno || '')}</textarea>
                    <div style="margin-top: 8px;">
                        <div style="font-size: 11px; color: var(--text-muted); margin-bottom: 4px;">Prévia (Aluno):</div>
                        <div id="msg-prev-aluno-${keySafe}" style="font-size: 12px; color: #cbd5e1; background: rgba(15, 23, 42, 0.65); padding: 10px; border-radius: 8px; white-space: pre-wrap;">${UI.escapeHtml(this.renderSamplePreview(rule.mensagem_aluno, includeLink))}</div>
                    </div>
                </div>
            ` : '';

            const adminPanelHtml = ev.supportsAdmin ? `
                <div style="background: rgba(255,255,255,0.025); border: 1px solid rgba(255,255,255,0.07); border-radius: 10px; padding: 14px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 10px;">
                        <strong style="font-size: 13px; color: #fb923c;">Mensagem para o Admin</strong>
                        <span style="font-size: 11px; color: var(--text-muted);">Editável para alertas internos</span>
                    </div>
                    <textarea class="form-input" rows="4" data-event-key="${keySafe}" data-field="mensagem_admin" maxlength="2500" style="font-size: 13px; line-height: 1.45; resize: vertical;">${UI.escapeHtml(rule.mensagem_admin || '')}</textarea>
                    <div style="margin-top: 8px;">
                        <div style="font-size: 11px; color: var(--text-muted); margin-bottom: 4px;">Prévia (Admin):</div>
                        <div id="msg-prev-admin-${keySafe}" style="font-size: 12px; color: #cbd5e1; background: rgba(15, 23, 42, 0.65); padding: 10px; border-radius: 8px; white-space: pre-wrap;">${UI.escapeHtml(this.renderSamplePreview(rule.mensagem_admin, includeLink))}</div>
                    </div>
                </div>
            ` : '';

            const schedulePanelHtml = ev.supportsScheduleConfig ? `
                <div style="background: rgba(249, 115, 22, 0.08); border: 1px solid rgba(249, 115, 22, 0.32); border-radius: 10px; padding: 14px; margin-bottom: 12px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;">
                        <label style="display: flex; align-items: center; gap: 8px; font-size: 13.5px; font-weight: 700; color: #ffffff; cursor: pointer;">
                            <input type="checkbox" data-event-key="${keySafe}" data-field="ativo" ${rule.ativo ? 'checked' : ''} style="width: 17px; height: 17px; accent-color: #f97316;">
                            <span>Ativar envio automático por dias sem treinar</span>
                        </label>
                        <button type="button" class="btn btn-secondary btn-sm" data-run-absence-check="1" style="border-color: rgba(56, 189, 248, 0.4); color: #38bdf8;">
                            ▶ Executar Verificação Agora
                        </button>
                    </div>
                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin-top: 12px;">
                        <div class="form-group" style="margin: 0;">
                            <label style="font-size: 12px; color: #cbd5e1; font-weight: 600;">Enviar após quantos dias sem treinar?</label>
                            <input type="number" class="form-input" min="1" max="90" data-event-key="${keySafe}" data-field="dias_sem_treino" value="${Number(rule.dias_sem_treino || 7)}">
                        </div>
                        <div class="form-group" style="margin: 0;">
                            <label style="font-size: 12px; color: #cbd5e1; font-weight: 600;">Intervalo mínimo para reenvio (dias)</label>
                            <input type="number" class="form-input" min="1" max="60" data-event-key="${keySafe}" data-field="intervalo_reenvio_dias" value="${Number(rule.intervalo_reenvio_dias || 7)}">
                        </div>
                    </div>
                </div>
            ` : '';

            return `
                <div class="card msg-rule-card ${isExpanded ? 'is-expanded' : ''} ${isActive ? '' : 'is-inactive'}" data-rule-card="${keySafe}">
                    <div class="msg-rule-row">
                        <div class="msg-rule-info">
                            <span class="msg-status-dot ${isActive ? 'is-on' : ''}" title="${isActive ? 'Regra ativa' : 'Nenhum canal ativo'}"></span>
                            <div>
                                <div class="msg-rule-meta">
                                    <h4 class="msg-rule-title">${UI.escapeHtml(ev.titulo)}</h4>
                                    <span class="msg-cat-badge">${UI.escapeHtml(ev.categoria)}</span>
                                </div>
                                <p class="msg-rule-desc">${UI.escapeHtml(ev.descricao)}</p>
                            </div>
                        </div>

                        <div class="msg-rule-controls">
                            ${inlineScheduleBadge}
                            ${inlineAlunoGroup}
                            ${inlineAdminGroup}
                            <button type="button" class="btn btn-secondary btn-sm" data-toggle-expand="${keySafe}">
                                ${isExpanded ? '▲ Recolher' : '✏️ Editar texto'}
                            </button>
                        </div>
                    </div>

                    ${isExpanded ? `
                        <div class="msg-rule-body">
                            ${schedulePanelHtml}

                            <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 12px;">
                                <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                                    <span style="font-size: 11px; color: var(--text-muted);">Variáveis:</span>
                                    ${varChips}
                                </div>
                                <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                                    <label class="msg-toggle-pill is-link ${rule.incluir_link ? 'is-checked' : ''}">
                                        <input type="checkbox" data-event-key="${keySafe}" data-field="incluir_link" ${rule.incluir_link ? 'checked' : ''}>
                                        <span>Incluir link do portal</span>
                                    </label>
                                    <button type="button" class="btn btn-secondary btn-sm" data-reset-event="${keySafe}" title="Restaurar textos originais deste serviço">
                                        ↺ Restaurar Padrão
                                    </button>
                                </div>
                            </div>

                            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 14px;">
                                ${alunoPanelHtml}
                                ${adminPanelHtml}
                            </div>
                        </div>
                    ` : ''}
                </div>
            `;
        }).join('');
    },

    async saveConfig() {
        if (!this.config) return;
        const btns = [
            document.getElementById('btn-msg-salvar-config'),
            document.getElementById('btn-msg-salvar-config-geral'),
            document.getElementById('btn-msg-salvar-dirty')
        ].filter(Boolean);
        btns.forEach((btn) => {
            btn.disabled = true;
            btn.dataset.origLabel = btn.textContent;
            btn.textContent = 'Salvando...';
        });

        try {
            const payload = {
                portal_url: document.getElementById('msg-cfg-portal-url')?.value?.trim() || 'https://gestor.procombate.com',
                incluir_link_padrao: document.getElementById('msg-cfg-incluir-link')?.checked !== false,
                admin_whatsapp: document.getElementById('msg-cfg-admin-whatsapp')?.value?.trim() || '',
                admin_email: document.getElementById('msg-cfg-admin-email')?.value?.trim() || '',
                regras: this.config.regras
            };

            const res = await API.put('/mensagens-config', payload);
            if (!res?.success) {
                throw new Error(res?.error || 'Falha ao salvar configurações.');
            }
            this.config = res.data;
            this.fillGeneralFields();
            this.updateServicesSummary();
            this.updateAllServicePreviews();
            this.markDirty(false);
            UI.showToast(res.message || 'Configurações salvas com sucesso!', 'success');
        } catch (err) {
            UI.showToast(err.message || 'Erro ao salvar configurações.', 'error');
        } finally {
            btns.forEach((btn) => {
                btn.disabled = false;
                if (btn.dataset.origLabel) btn.textContent = btn.dataset.origLabel;
            });
        }
    },

    async restoreDefaults(eventKey = null) {
        const msg = eventKey
            ? 'Restaurar as opções e o texto predefinido deste serviço?'
            : 'Restaurar todos os serviços para as mensagens e marcações predefinidas?';
        if (!confirm(msg)) return;

        try {
            const res = await API.post('/mensagens-config/restaurar-padrao', { event_key: eventKey });
            if (!res?.success) {
                throw new Error(res?.error || 'Falha ao restaurar padrões.');
            }
            this.config = res.data;
            this.fillGeneralFields();
            this.updateServicesSummary();
            this.renderServicesList();
            this.markDirty(false);
            UI.showToast(res.message || 'Textos padrão restaurados!', 'success');
        } catch (err) {
            UI.showToast(err.message || 'Erro ao restaurar padrões.', 'error');
        }
    },

    populateManualPresets() {
        const select = document.getElementById('msg-manual-preset');
        if (!select) return;
        select.innerHTML = `<option value="">-- Escolha um modelo predefinido --</option>`;
        for (const preset of this.manualPresets) {
            const opt = document.createElement('option');
            opt.value = preset.id;
            opt.textContent = preset.nome;
            select.appendChild(opt);
        }
        if (this.manualPresets.length > 0 && !document.getElementById('msg-manual-texto')?.value) {
            select.value = this.manualPresets[0].id;
            this.applyManualPreset();
        }
    },

    applyManualPreset() {
        const presetId = document.getElementById('msg-manual-preset')?.value;
        if (!presetId) return;
        const preset = this.manualPresets.find(p => p.id === presetId);
        if (!preset) return;

        const tituloEl = document.getElementById('msg-manual-titulo');
        const textoEl = document.getElementById('msg-manual-texto');
        const linkEl = document.getElementById('msg-manual-incluir-link');

        if (tituloEl) tituloEl.value = preset.titulo || '';
        if (textoEl) textoEl.value = preset.mensagem || '';
        if (linkEl && preset.incluir_link !== undefined) linkEl.checked = Boolean(preset.incluir_link);
        this.updateManualPreview();
    },

    updateManualPreview() {
        const previewEl = document.getElementById('msg-manual-preview');
        const texto = document.getElementById('msg-manual-texto')?.value || '';
        const incluirLink = document.getElementById('msg-manual-incluir-link')?.checked !== false;
        if (!previewEl) return;
        previewEl.textContent = this.renderSamplePreview(texto, incluirLink);
    },

    async runAutomaticAbsenceCheck(btn = null) {
        const originalText = btn ? btn.textContent : '▶ Executar Verificação Agora';
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Verificando...';
        }
        try {
            await this.saveConfig();
            const res = await API.post('/mensagens-config/faltas-automaticas/executar', {});
            UI.showToast(res.message || 'Verificação automática concluída!', 'success');
        } catch (err) {
            UI.showToast(err.message || 'Erro ao executar verificação de faltas.', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = originalText;
            }
        }
    },

    isBulkDestino(val) {
        return ['todos_alunos', 'alunos_ativos', 'alunos_inativos', 'todos_alunos_geral'].includes(val);
    },

    updateManualDestinoCount() {
        const countEl = document.getElementById('msg-manual-destino-count');
        const destino = document.getElementById('msg-manual-destino')?.value || 'alunos_ativos';
        if (!countEl || !this.manualAlunosCounts) return;

        const c = this.manualAlunosCounts;
        if (destino === 'alunos_ativos' || destino === 'todos_alunos') {
            countEl.textContent = `Destinatários estimados: ${c.ativos} aluno(s) ativo(s).`;
        } else if (destino === 'alunos_inativos') {
            countEl.textContent = `Destinatários estimados: ${c.inativos} aluno(s) inativo(s).`;
        } else if (destino === 'todos_alunos_geral') {
            countEl.textContent = `Destinatários estimados: ${c.total} aluno(s) (${c.ativos} ativos + ${c.inativos} inativos).`;
        } else {
            countEl.textContent = '';
        }
    },

    async loadManualAlunos() {
        const select = document.getElementById('msg-manual-aluno-id');
        if (!select) return;

        try {
            let lista = [];
            const res = await API.get('/alunos');
            if (res?.success && Array.isArray(res.data)) {
                lista = res.data;
            } else if (window.AlunosModule && Array.isArray(AlunosModule.alunosData) && AlunosModule.alunosData.length > 0) {
                lista = AlunosModule.alunosData;
            }

            const ativos = lista.filter(a => String(a?.status || '').toLowerCase() === 'ativo').length;
            const inativos = lista.filter(a => String(a?.status || '').toLowerCase() === 'inativo').length;
            this.manualAlunosCounts = { ativos, inativos, total: lista.length };
            this.updateManualDestinoCount();

            select.innerHTML = `<option value="">-- Selecione um aluno --</option>`;
            const ordenados = [...lista]
                .filter(a => a && a.id)
                .sort((a, b) => String(a.nome_completo || '').localeCompare(String(b.nome_completo || ''), 'pt-BR'));

            for (const aluno of ordenados) {
                const opt = document.createElement('option');
                opt.value = String(aluno.id);
                const statusTag = String(aluno.status || 'ativo').toUpperCase();
                const contato = aluno.telefone_whatsapp || aluno.email || 'sem contato';
                opt.textContent = `${aluno.nome_completo} [${statusTag}] (${contato})`;
                select.appendChild(opt);
            }
        } catch (err) {
            console.warn('[MensagensConfig] Erro ao carregar alunos:', err.message);
        }
    },

    updateAntiBanVisibility() {
        const box = document.getElementById('msg-manual-antiban-box');
        if (!box) return;
        const destino = document.getElementById('msg-manual-destino')?.value || 'alunos_ativos';
        const waChecked = document.getElementById('msg-manual-wa')?.checked === true;
        box.style.display = (this.isBulkDestino(destino) && waChecked) ? 'block' : 'none';
    },

    stopWaQueuePolling() {
        if (this.waQueuePollTimer) {
            clearTimeout(this.waQueuePollTimer);
            this.waQueuePollTimer = null;
        }
    },

    scheduleWaQueuePolling() {
        this.stopWaQueuePolling();
        const tabManual = document.getElementById('tab-msg-manual');
        const active = this.waQueueState?.active;
        const shouldPoll = Boolean(
            tabManual
            && tabManual.style.display !== 'none'
            && active
            && ['em_andamento', 'pausado'].includes(active.status)
        );
        if (!shouldPoll) return;
        this.waQueuePollTimer = setTimeout(() => this.loadWaQueueStatus(), 3000);
    },

    async loadWaQueueStatus(forcePoll = false) {
        try {
            const res = await API.get('/mensagens-config/fila-whatsapp');
            if (!res?.success || !res.data) return;
            this.waQueueState = res.data;
            this.renderWaQueuePanel(res.data);
            if (forcePoll || ['em_andamento', 'pausado'].includes(res.data?.active?.status)) {
                this.scheduleWaQueuePolling();
            } else {
                this.stopWaQueuePolling();
            }
        } catch (err) {
            console.warn('[MensagensConfig] Falha ao consultar fila WhatsApp:', err.message);
        }
    },

    renderWaQueuePanel(state) {
        const quotaEl = document.getElementById('msg-manual-quota-info');
        const quota = state?.quota;
        if (quotaEl && quota) {
            const usados = Number(quota.enviados_hoje || 0);
            const limite = Number(quota.limite_diario || 150);
            const restantes = Number(quota.restantes_hoje || 0);
            quotaEl.textContent = `Cota diária segura: ${usados} / ${limite} envios (${restantes} restantes hoje)`;
        }

        const panel = document.getElementById('msg-wa-queue-panel');
        if (!panel) return;

        const camp = state?.active;
        if (!camp) {
            panel.style.display = 'none';
            return;
        }

        panel.style.display = 'block';

        const totalFila = Math.max(1, Number(camp.total_fila || 0));
        const processados = Math.min(totalFila, totalFila - Number(camp.restantes || 0));
        const pct = Math.min(100, Math.round((processados / totalFila) * 100));

        const titleEl = document.getElementById('msg-wa-queue-title');
        const subtitleEl = document.getElementById('msg-wa-queue-subtitle');
        const badgeEl = document.getElementById('msg-wa-queue-status-badge');
        const barEl = document.getElementById('msg-wa-queue-progress-bar');
        const pctEl = document.getElementById('msg-wa-queue-progress-pct');
        const sentEl = document.getElementById('msg-wa-queue-sent');
        const remEl = document.getElementById('msg-wa-queue-remaining');
        const skipEl = document.getElementById('msg-wa-queue-skipped');
        const failEl = document.getElementById('msg-wa-queue-failed');
        const liveEl = document.getElementById('msg-wa-queue-live-info');
        const alertEl = document.getElementById('msg-wa-queue-pause-alert');

        if (titleEl) titleEl.textContent = `Fila WhatsApp: ${camp.titulo || 'Comunicado'}`;
        if (subtitleEl) {
            const estMin = Math.max(1, Math.round(Number(camp.estimativa_segundos || 0) / 60));
            subtitleEl.textContent = `Modo: ${camp.perfil_label || camp.perfil} • Total na fila: ${camp.total_fila} • Estimativa inicial: ~${estMin} min`;
        }

        const badgeMap = {
            em_andamento: { text: camp.em_pausa_lote ? 'Pausa de Lote (Anti-Ban)' : 'Em Andamento', cls: 'is-running' },
            pausado: { text: 'Pausado', cls: 'is-paused' },
            concluido: { text: 'Concluído', cls: 'is-done' },
            cancelado: { text: 'Cancelado', cls: 'is-canceled' }
        };
        const badgeCfg = badgeMap[camp.status] || badgeMap.em_andamento;
        if (badgeEl) {
            badgeEl.textContent = badgeCfg.text;
            badgeEl.className = `wa-queue-badge ${badgeCfg.cls}`;
        }

        if (barEl) barEl.style.width = `${pct}%`;
        if (pctEl) pctEl.textContent = `${pct}%`;
        if (sentEl) sentEl.textContent = String(Number(camp.enviados || 0));
        if (remEl) remEl.textContent = String(Number(camp.restantes || 0));
        if (skipEl) skipEl.textContent = String(Number(camp.ignorados || 0));
        if (failEl) failEl.textContent = String(Number(camp.falhas || 0));

        if (liveEl) {
            if (camp.status === 'em_andamento') {
                if (camp.destinatario_atual) {
                    liveEl.textContent = `Enviando agora (digitando...) para: ${camp.destinatario_atual}`;
                } else if (camp.proximo_envio_em) {
                    const diffSec = Math.max(1, Math.ceil((new Date(camp.proximo_envio_em).getTime() - Date.now()) / 1000));
                    liveEl.textContent = camp.em_pausa_lote
                        ? `Descanso de segurança entre lotes... próximo envio em ~${diffSec}s.`
                        : `Intervalo aleatório anti-bloqueio... próximo envio em ~${diffSec}s.`;
                } else {
                    liveEl.textContent = 'Processando próximo destinatário da fila...';
                }
            } else if (camp.status === 'pausado') {
                liveEl.textContent = `Fila pausada com ${Number(camp.restantes || 0)} envio(s) pendente(s).`;
            } else if (camp.status === 'concluido') {
                liveEl.textContent = `Disparo finalizado! ${Number(camp.enviados || 0)} enviado(s), ${Number(camp.ignorados || 0)} ignorado(s), ${Number(camp.falhas || 0)} falha(s).`;
            } else {
                liveEl.textContent = `Disparo cancelado com ${Number(camp.enviados || 0)} mensagem(ns) já enviada(s).`;
            }
        }

        if (alertEl) {
            if (camp.motivo_pausa && ['pausado', 'cancelado'].includes(camp.status)) {
                alertEl.style.display = 'block';
                alertEl.textContent = camp.motivo_pausa;
            } else {
                alertEl.style.display = 'none';
                alertEl.textContent = '';
            }
        }

        const btnPause = document.getElementById('btn-wa-queue-pause');
        const btnResume = document.getElementById('btn-wa-queue-resume');
        const btnCancel = document.getElementById('btn-wa-queue-cancel');
        if (btnPause) btnPause.style.display = camp.status === 'em_andamento' ? 'inline-flex' : 'none';
        if (btnResume) btnResume.style.display = camp.status === 'pausado' ? 'inline-flex' : 'none';
        if (btnCancel) btnCancel.style.display = ['em_andamento', 'pausado'].includes(camp.status) ? 'inline-flex' : 'none';
    },

    async controlWaQueue(action) {
        if (!['pausar', 'retomar', 'cancelar'].includes(action)) return;
        if (action === 'cancelar' && !confirm('Deseja cancelar o restante desta fila de envio no WhatsApp?')) {
            return;
        }
        try {
            const res = await API.post(`/mensagens-config/fila-whatsapp/${action}`, {});
            if (!res?.success) {
                throw new Error(res?.error || 'Não foi possível atualizar a fila.');
            }
            UI.showToast(res.message || 'Fila atualizada.', 'success');
            if (res.data) {
                this.waQueueState = res.data;
                this.renderWaQueuePanel(res.data);
                this.scheduleWaQueuePolling();
            }
        } catch (err) {
            UI.showToast(err.message || 'Erro ao controlar fila do WhatsApp.', 'error');
        }
    },

    async submitManualMessage() {
        const btn = document.getElementById('btn-enviar-msg-manual');
        const destinoTipo = document.getElementById('msg-manual-destino')?.value || 'alunos_ativos';
        const alunoId = document.getElementById('msg-manual-aluno-id')?.value || '';
        const enviarWhatsapp = document.getElementById('msg-manual-wa')?.checked === true;
        const enviarEmail = document.getElementById('msg-manual-email')?.checked === true;
        const incluirLink = document.getElementById('msg-manual-incluir-link')?.checked !== false;
        const publicarNoPortal = document.getElementById('msg-manual-publicar-portal')?.checked === true;
        const modoEnvio = document.getElementById('msg-manual-modo-envio')?.value || 'seguro';
        const personalizarSaudacao = document.getElementById('msg-manual-personalizar-saudacao')?.checked !== false;
        const apenasHorarioComercial = document.getElementById('msg-manual-horario-comercial')?.checked === true;
        const titulo = document.getElementById('msg-manual-titulo')?.value?.trim() || '';
        const mensagem = document.getElementById('msg-manual-texto')?.value?.trim() || '';

        if (!enviarWhatsapp && !enviarEmail) {
            UI.showToast('Selecione pelo menos um canal (WhatsApp ou E-mail).', 'warning');
            return;
        }
        if (destinoTipo === 'aluno' && !alunoId) {
            UI.showToast('Selecione o aluno destinatário.', 'warning');
            return;
        }
        if (!titulo || !mensagem) {
            UI.showToast('Preencha o título e o texto da mensagem.', 'warning');
            return;
        }

        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Processando...';
        }

        try {
            const isBulk = this.isBulkDestino(destinoTipo);
            const res = await API.post('/mensagens-config/enviar-manual', {
                destino_tipo: destinoTipo,
                aluno_id: destinoTipo === 'aluno' ? Number(alunoId) : null,
                enviar_whatsapp: enviarWhatsapp,
                enviar_email: enviarEmail,
                incluir_link: incluirLink,
                publicar_no_portal: ['todos_alunos', 'alunos_ativos', 'todos_alunos_geral'].includes(destinoTipo) && publicarNoPortal,
                modo_envio: modoEnvio,
                personalizar_saudacao: personalizarSaudacao,
                apenas_horario_comercial: apenasHorarioComercial,
                titulo,
                mensagem
            });

            if (!res?.success) {
                throw new Error(res?.error || 'Falha ao enviar mensagem.');
            }
            UI.showToast(res.message || 'Mensagem enviada com sucesso!', 'success');
            if (res.data?.whatsapp_queue || (isBulk && enviarWhatsapp)) {
                await this.loadWaQueueStatus(true);
            }
        } catch (err) {
            UI.showToast(err.message || 'Erro ao enviar mensagem.', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = 'Enviar Mensagem Agora';
            }
        }
    },

    async loadLogsAndPendentes() {
        await Promise.allSettled([this.loadPendentes(), this.loadLogs()]);
    },

    async loadPendentes() {
        const container = document.getElementById('lista-cadastros-pendentes');
        const busca = document.getElementById('msg-pendentes-busca')?.value?.trim() || '';
        try {
            const qs = busca ? `?busca=${encodeURIComponent(busca)}` : '';
            const res = await API.get(`/mensagens-config/pendentes${qs}`);
            if (!res?.success) throw new Error(res?.error || 'Falha ao carregar pendentes.');

            const lista = Array.isArray(res.data) ? res.data : [];
            const badge = document.getElementById('badge-msg-pendentes');
            if (badge && !busca) {
                if (lista.length > 0) {
                    badge.textContent = String(lista.length);
                    badge.style.display = 'inline-block';
                } else {
                    badge.style.display = 'none';
                }
            }

            if (container) this.renderPendentes(lista);
        } catch (err) {
            if (container) {
                container.innerHTML = `<div style="padding: 16px; text-align: center; color: #fca5a5;">${UI.escapeHtml(err.message || 'Erro ao carregar pendentes.')}</div>`;
            }
        }
    },

    renderPendentes(lista) {
        const container = document.getElementById('lista-cadastros-pendentes');
        if (!container) return;

        if (!Array.isArray(lista) || lista.length === 0) {
            container.innerHTML = `<div style="padding: 18px; text-align: center; color: var(--text-muted); background: rgba(255,255,255,0.02); border-radius: 10px;">Nenhum cadastro pendente de confirmação de e-mail no momento.</div>`;
            return;
        }

        container.innerHTML = lista.map(item => {
            const uid = Number(item.usuario_id);
            const dataCad = item.created_at ? new Date(item.created_at).toLocaleString('pt-BR') : '-';
            const ultimoEnvio = item.ultimo_envio_codigo ? new Date(item.ultimo_envio_codigo).toLocaleString('pt-BR') : 'Nenhum';
            const tentativas = Number(item.tentativas_codigo || 0);

            return `
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 14px; flex-wrap: wrap; padding: 14px; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px;">
                    <div style="min-width: 230px; flex: 1;">
                        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                            <strong style="color: #ffffff; font-size: 14px;">${UI.escapeHtml(item.nome_completo)}</strong>
                            <span style="font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: rgba(245, 158, 11, 0.16); color: #fbbf24;">Aguardando Confirmação</span>
                        </div>
                        <div style="font-size: 13px; color: #38bdf8; margin-top: 4px; word-break: break-all;">
                            ${UI.escapeHtml(item.email)}
                        </div>
                        <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 4px;">
                            WhatsApp: ${UI.escapeHtml(item.telefone_whatsapp || 'Não informado')} • Cadastrado em: ${UI.escapeHtml(dataCad)} • Códigos gerados: ${tentativas} (Último: ${UI.escapeHtml(ultimoEnvio)})
                        </div>
                    </div>
                    <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                        <button type="button" class="btn btn-secondary btn-sm"
                            data-pendente-action="corrigir"
                            data-usuario-id="${uid}"
                            data-email-atual="${UI.escapeHtml(item.email)}">
                            Corrigir E-mail
                        </button>
                        <button type="button" class="btn btn-secondary btn-sm"
                            data-pendente-action="reenviar"
                            data-usuario-id="${uid}">
                            Reenviar Código
                        </button>
                        <button type="button" class="btn btn-primary btn-sm"
                            data-pendente-action="ativar"
                            data-usuario-id="${uid}"
                            style="background: #16a34a; border-color: #16a34a;">
                            Ativar Conta
                        </button>
                    </div>
                </div>
            `;
        }).join('');
    },

    async reenviarCodigoPendente(usuarioId, btnEl) {
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.textContent = 'Enviando...';
        }
        try {
            const res = await API.post(`/mensagens-config/pendentes/${usuarioId}/reenviar`, {});
            if (!res?.success) throw new Error(res?.error || 'Falha ao reenviar código.');
            UI.showToast(res.message, res.enviado ? 'success' : 'warning');
            await this.loadLogsAndPendentes();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao reenviar código.', 'error');
        } finally {
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.textContent = 'Reenviar Código';
            }
        }
    },

    async corrigirEmailPendente(usuarioId, emailAtual) {
        const novoEmail = prompt('Digite o e-mail corrigido para este aluno:', emailAtual || '');
        if (novoEmail === null) return;
        const cleanEmail = novoEmail.trim();
        if (!cleanEmail) return;

        try {
            const res = await API.post(`/mensagens-config/pendentes/${usuarioId}/corrigir-email`, {
                novo_email: cleanEmail,
                reenviar_codigo: true
            });
            if (!res?.success) throw new Error(res?.error || 'Falha ao corrigir e-mail.');
            UI.showToast(res.message, res.enviado ? 'success' : 'warning');
            await this.loadLogsAndPendentes();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao corrigir e-mail.', 'error');
        }
    },

    async ativarContaPendente(usuarioId, btnEl) {
        if (!confirm('Confirmar manualmente o e-mail e liberar acesso imediato para este aluno?')) return;
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.textContent = 'Ativando...';
        }
        try {
            const res = await API.post(`/mensagens-config/pendentes/${usuarioId}/ativar`, {});
            if (!res?.success) throw new Error(res?.error || 'Falha ao ativar cadastro.');
            UI.showToast(res.message || 'Conta ativada com sucesso!', 'success');
            await this.loadPendentes();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao ativar cadastro.', 'error');
        } finally {
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.textContent = 'Ativar Conta';
            }
        }
    },

    async loadLogs() {
        const tbody = document.getElementById('tabela-logs-envios-corpo');
        if (!tbody) return;

        const canal = document.getElementById('msg-logs-canal')?.value || '';
        const status = document.getElementById('msg-logs-status')?.value || '';
        const busca = document.getElementById('msg-logs-busca')?.value?.trim() || '';
        const page = Math.max(1, Number(this.logsPage) || 1);
        const limit = Math.max(5, Number(this.logsLimit) || 15);

        const params = new URLSearchParams();
        if (canal) params.set('canal', canal);
        if (status) params.set('status', status);
        if (busca) params.set('busca', busca);
        params.set('page', String(page));
        params.set('limit', String(limit));

        try {
            const res = await API.get(`/mensagens-config/logs?${params.toString()}`);
            if (!res?.success || !res.data) throw new Error(res?.error || 'Falha ao carregar logs.');
            const pag = res.data.pagination || {
                page,
                limit,
                total: (res.data.logs || []).length,
                total_pages: 1,
                has_prev: false,
                has_next: false,
                from: (res.data.logs || []).length > 0 ? 1 : 0,
                to: (res.data.logs || []).length
            };
            this.logsPagination = pag;
            this.logsPage = Number(pag.page) || 1;
            this.renderLogs(res.data.logs || [], res.data.stats || {}, pag);
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: #fca5a5;">${UI.escapeHtml(err.message || 'Erro ao carregar histórico.')}</td></tr>`;
            this.renderLogsPagination({ page: 1, limit, total: 0, total_pages: 1, has_prev: false, has_next: false, from: 0, to: 0 });
        }
    },

    renderLogs(logs, stats, pagination) {
        const tbody = document.getElementById('tabela-logs-envios-corpo');
        if (!tbody) return;

        const envEl = document.getElementById('logs-stat-enviados');
        const errEl = document.getElementById('logs-stat-erros');
        const ignEl = document.getElementById('logs-stat-ignorados');
        if (envEl) envEl.textContent = `Enviados (30d): ${Number(stats.enviados || 0)}`;
        if (errEl) errEl.textContent = `Erros (30d): ${Number(stats.erros || 0)}`;
        if (ignEl) ignEl.textContent = `Ignorados (30d): ${Number(stats.ignorados || 0)}`;

        this.renderLogsPagination(pagination || this.logsPagination);

        if (!Array.isArray(logs) || logs.length === 0) {
            tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--text-muted); padding: 20px;">Nenhum registro de envio encontrado.</td></tr>`;
            return;
        }

        const statusBadges = {
            enviado: { bg: 'rgba(34, 197, 94, 0.16)', color: '#4ade80', label: 'Enviado' },
            simulado: { bg: 'rgba(56, 189, 248, 0.16)', color: '#38bdf8', label: 'Simulado' },
            ignorado: { bg: 'rgba(245, 158, 11, 0.16)', color: '#fbbf24', label: 'Ignorado' },
            erro: { bg: 'rgba(239, 68, 68, 0.18)', color: '#fca5a5', label: 'Erro' }
        };

        tbody.innerHTML = logs.map(row => {
            const dt = row.created_at ? new Date(row.created_at).toLocaleString('pt-BR') : '-';
            const st = statusBadges[row.status] || statusBadges.erro;
            const canalBadge = row.canal === 'whatsapp'
                ? `<span style="font-size: 11px; font-weight: 700; color: #4ade80;">WhatsApp</span>`
                : `<span style="font-size: 11px; font-weight: 700; color: #38bdf8;">E-mail</span>`;

            const detalhe = row.erro_detalhe
                ? `<span style="color: ${row.status === 'erro' ? '#fca5a5' : '#cbd5e1'};">${UI.escapeHtml(row.erro_detalhe)}</span>`
                : (row.message_id ? `<span style="color: var(--text-muted); font-size: 11px;">ID: ${UI.escapeHtml(row.message_id)}</span>` : '<span style="color: var(--text-muted);">-</span>');

            return `
                <tr>
                    <td style="white-space: nowrap; font-size: 12px;">${UI.escapeHtml(dt)}</td>
                    <td>${canalBadge}</td>
                    <td style="font-size: 12.5px; word-break: break-all;">${UI.escapeHtml(row.destinatario)}</td>
                    <td style="font-size: 12.5px;">
                        <div>${UI.escapeHtml(row.assunto || '-')}</div>
                        <div style="font-size: 11px; color: var(--text-muted);">${UI.escapeHtml(row.tipo || '')}</div>
                    </td>
                    <td>
                        <span style="font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 999px; background: ${st.bg}; color: ${st.color};">
                            ${UI.escapeHtml(st.label)}
                        </span>
                    </td>
                    <td style="font-size: 12px; max-width: 280px; word-break: break-word;">${detalhe}</td>
                </tr>
            `;
        }).join('');
    },

    renderLogsPagination(pagination) {
        const p = pagination || {};
        const total = Number(p.total || 0);
        const page = Number(p.page || 1);
        const totalPages = Math.max(1, Number(p.total_pages || 1));
        const from = Number(p.from || 0);
        const to = Number(p.to || 0);

        const infoEl = document.getElementById('msg-logs-pagination-info');
        if (infoEl) {
            infoEl.textContent = total === 0
                ? 'Nenhum registro encontrado'
                : `Mostrando ${from}–${to} de ${total} registro${total === 1 ? '' : 's'} (Página ${page} de ${totalPages})`;
        }

        const prevBtn = document.getElementById('btn-msg-logs-prev');
        const nextBtn = document.getElementById('btn-msg-logs-next');
        if (prevBtn) prevBtn.disabled = !p.has_prev;
        if (nextBtn) nextBtn.disabled = !p.has_next;

        const numbersEl = document.getElementById('msg-logs-page-numbers');
        if (!numbersEl) return;

        if (total === 0) {
            numbersEl.innerHTML = '';
            return;
        }

        const maxButtons = 5;
        let start = Math.max(1, page - Math.floor(maxButtons / 2));
        let end = Math.min(totalPages, start + maxButtons - 1);
        if (end - start + 1 < maxButtons) {
            start = Math.max(1, end - maxButtons + 1);
        }

        const parts = [];
        if (start > 1) {
            parts.push(`<button type="button" class="btn btn-secondary btn-sm" data-logs-page="1">1</button>`);
            if (start > 2) parts.push(`<span class="msg-logs-page-ellipsis">...</span>`);
        }

        for (let i = start; i <= end; i++) {
            const cls = i === page ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
            parts.push(`<button type="button" class="${cls}" data-logs-page="${Number(i)}">${Number(i)}</button>`);
        }

        if (end < totalPages) {
            if (end < totalPages - 1) parts.push(`<span class="msg-logs-page-ellipsis">...</span>`);
            parts.push(`<button type="button" class="btn btn-secondary btn-sm" data-logs-page="${Number(totalPages)}">${Number(totalPages)}</button>`);
        }

        numbersEl.innerHTML = parts.join('');
    }
};

window.MensagensConfigModule = MensagensConfigModule;
