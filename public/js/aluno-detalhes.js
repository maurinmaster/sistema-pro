// Visualizador do Dossiê 360° do Aluno e Gestão Contratual / Matrículas
const AlunoDetalhesModule = {
    currentAlunoId: null,
    currentMatricula: null,
    currentData: null,
    currentAvaliacao: null,
    planosCache: [],
    rpgFormState: { apto_sparring: null, criterios: {} },
    rpgCompareId: null,
    rpgExpandedEvalId: null,
    rpgFormularios: [],
    rpgSelectedFormularioId: null,
    rpgFormEditorState: null,
    rpgFormulariosOpenedFromEval: false,
    rpgEditingEvalId: null,
    rpgEditingSnapshotForm: null,
    presencaCalState: { year: null, month: null, selectedDate: null, cache: {}, todayIso: null, dataCadastro: null },
    modalidadesCache: [],
    turmasCache: [],
    _calLongPressTimer: null,
    _calLongPressTriggered: false,
    _calPressStartPos: null,

    init() {
        // Tab switching no Dossiê
        document.querySelectorAll('.dossier-tab-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const targetTab = e.currentTarget.getAttribute('data-tab');
                this.switchTab(targetTab);
            });
        });

        // Ações rápidas inline nos cards da aba Geral (delegação segura sem interpolação inline)
        const tabGeralEl = document.getElementById('dossier-tab-geral');
        if (tabGeralEl) {
            tabGeralEl.addEventListener('click', (e) => {
                const copyBtn = e.target.closest('.dossier-copy-btn[data-copy-value]');
                if (copyBtn) {
                    const copyVal = copyBtn.getAttribute('data-copy-value') || '';
                    this.copyToClipboard(copyVal, copyBtn);
                    return;
                }
                const medicalBtn = e.target.closest('.dossier-open-medical-btn[data-aluno-id]');
                if (medicalBtn) {
                    const alunoId = Number(medicalBtn.getAttribute('data-aluno-id'));
                    if (Number.isInteger(alunoId) && alunoId > 0) {
                        this.openMedicalEdit(alunoId);
                    }
                }
            });
        }

        this.bindContractEvents();
        this.bindAvaliacaoEvents();
        this.bindPresencasCalendarEvents();
        this.bindTabsScrollEvents();

        const dossieAvatarEl = document.getElementById('dossie-avatar');
        if (dossieAvatarEl) {
            dossieAvatarEl.addEventListener('click', () => {
                const aluno = this.currentData?.aluno;
                if (!aluno) return;
                const formattedNome = window.AlunosModule?.formatNomeDisplay
                    ? AlunosModule.formatNomeDisplay(aluno.nome_completo)
                    : (aluno.nome_completo || 'Aluno');
                const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(formattedNome)}&background=0284c7&color=fff&size=512`;
                const fotoSegura = UI.getSafeImageUrl(aluno.foto_perfil_url, '');
                UI.openPhotoLightbox(fotoSegura || fallbackAvatar, formattedNome, {
                    isFallback: !fotoSegura,
                    fallbackUrl: fallbackAvatar
                });
            });
        }
    },

    bindTabsScrollEvents() {
        const tabsEl = document.querySelector('#modal-dossie .dossier-tabs');
        const btnLeft = document.getElementById('dossie-tabs-scroll-left');
        const btnRight = document.getElementById('dossie-tabs-scroll-right');
        const scrollBody = document.querySelector('#modal-dossie .dossier-scroll-body');
        const tabsWrap = document.getElementById('dossier-tabs-wrap') || document.querySelector('#modal-dossie .dossier-tabs-wrap');

        if (tabsEl) {
            tabsEl.addEventListener('scroll', () => this.updateTabsScrollState(), { passive: true });
        }
        if (btnLeft && tabsEl) {
            btnLeft.addEventListener('click', () => {
                tabsEl.scrollBy({ left: -160, behavior: 'smooth' });
            });
        }
        if (btnRight && tabsEl) {
            btnRight.addEventListener('click', () => {
                tabsEl.scrollBy({ left: 160, behavior: 'smooth' });
            });
        }
        if (scrollBody && tabsWrap) {
            scrollBody.addEventListener('scroll', () => {
                tabsWrap.classList.toggle('is-scrolled', scrollBody.scrollTop > 4);
            }, { passive: true });
        }
        window.addEventListener('resize', () => this.updateTabsScrollState(), { passive: true });
    },

    updateTabsScrollState() {
        const tabsWrap = document.getElementById('dossier-tabs-wrap') || document.querySelector('#modal-dossie .dossier-tabs-wrap');
        const tabsEl = document.querySelector('#modal-dossie .dossier-tabs');
        if (!tabsWrap || !tabsEl) return;

        const maxScroll = Math.max(0, tabsEl.scrollWidth - tabsEl.clientWidth);
        const canLeft = maxScroll > 4 && tabsEl.scrollLeft > 4;
        const canRight = maxScroll > 4 && tabsEl.scrollLeft < maxScroll - 4;

        tabsWrap.classList.toggle('can-scroll-left', canLeft);
        tabsWrap.classList.toggle('can-scroll-right', canRight);
    },

    scheduleTabsScrollSync() {
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => this.updateTabsScrollState());
        } else {
            this.updateTabsScrollState();
        }
        setTimeout(() => this.updateTabsScrollState(), 180);
    },

    toggleDeleteConfirm(show) {
        const box = document.getElementById('dossier-danger-confirm');
        if (!box) return;
        box.hidden = !show;
        if (show) {
            try {
                box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            } catch {
                // Ignora em ambientes sem scrollIntoView
            }
        }
    },

    async confirmDeleteAluno(alunoId, encodedNome) {
        if (window.AuthModule && !AuthModule.can('delete_alunos')) {
            UI.showToast('Você não tem permissão para remover cadastros.', 'warning');
            return;
        }
        const safeId = Number(alunoId);
        if (!Number.isInteger(safeId) || safeId <= 0) return;

        let nome = 'Aluno';
        try {
            nome = encodedNome ? decodeURIComponent(encodedNome) : nome;
        } catch {
            nome = String(encodedNome || nome);
        }

        const confirmBtn = document.getElementById('btn-confirm-delete-aluno-dossie');
        if (confirmBtn) {
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Movendo...';
        }

        try {
            const res = await API.delete(`/alunos/${safeId}`);
            if (!res || !res.success) {
                throw new Error(res?.error || 'Não foi possível mover o aluno para a lixeira.');
            }
            UI.showToast(`Aluno "${nome}" movido para a lixeira com sucesso.`, 'success');
            UI.closeModal('modal-dossie');
            if (window.AlunosModule) {
                if (typeof AlunosModule.loadAlunos === 'function') await AlunosModule.loadAlunos();
                if (typeof AlunosModule.atualizarContadorLixeira === 'function') await AlunosModule.atualizarContadorLixeira();
            }
        } catch (err) {
            UI.showToast(err?.message || 'Erro ao mover aluno para a lixeira.', 'error');
            if (confirmBtn) {
                confirmBtn.disabled = false;
                confirmBtn.textContent = 'Confirmar envio para Lixeira';
            }
        }
    },

    bindAvaliacaoEvents() {
        const formAvaliacao = document.getElementById('form-avaliacao-graduacao');
        if (formAvaliacao) {
            formAvaliacao.addEventListener('submit', (e) => this.submitAvaliacao(e));
        }

        const btnAprovar = document.getElementById('btn-aprovar-promocao');
        if (btnAprovar) {
            btnAprovar.addEventListener('click', () => this.aprovarPromocao());
        }

        // Formulário e controles da Avaliação Técnica RPG (Multi-Modalidade)
        const formDesempenho = document.getElementById('form-avaliacao-desempenho');
        if (formDesempenho) {
            formDesempenho.addEventListener('submit', (e) => this.submitAvaliacaoDesempenho(e));
        }

        document.getElementById('desempenho-formulario-id')?.addEventListener('change', (e) => {
            this.onRpgFormularioChange(e.target.value);
        });
        document.getElementById('btn-gerenciar-rpg-formularios-modal')?.addEventListener('click', () => {
            this.openModalRpgFormularios(true);
        });
        document.getElementById('btn-fechar-rpg-formularios')?.addEventListener('click', () => {
            this.closeModalRpgFormularios();
        });

        const rpgFormulariosBody = document.getElementById('rpg-formularios-body');
        if (rpgFormulariosBody) {
            rpgFormulariosBody.addEventListener('click', (e) => {
                const actionBtn = e.target.closest('[data-rpg-action]');
                if (!actionBtn) return;
                const action = actionBtn.getAttribute('data-rpg-action');
                const formId = actionBtn.getAttribute('data-form-id');
                const pilar = actionBtn.getAttribute('data-pilar');
                const idx = actionBtn.getAttribute('data-idx');

                if (action === 'new-form') this.startCreateRpgFormulario();
                else if (action === 'edit-form') this.startEditRpgFormulario(formId);
                else if (action === 'dup-form') this.duplicateRpgFormulario(formId);
                else if (action === 'del-form') this.deleteRpgFormulario(formId);
                else if (action === 'back-list') {
                    this.rpgFormEditorState = null;
                    this.renderRpgFormulariosModal();
                } else if (action === 'add-crit') this.addRpgEditorCriterion(pilar);
                else if (action === 'rem-crit') this.removeRpgEditorCriterion(pilar, Number(idx));
                else if (action === 'up-crit') this.moveRpgEditorCriterion(pilar, Number(idx), -1);
                else if (action === 'down-crit') this.moveRpgEditorCriterion(pilar, Number(idx), 1);
                else if (action === 'save-form') this.saveRpgFormulario();
            });
        }

        document.getElementById('btn-sparring-sim')?.addEventListener('click', () => this.setRpgAptoSparring(true));
        document.getElementById('btn-sparring-nao')?.addEventListener('click', () => this.setRpgAptoSparring(false));
        document.getElementById('btn-rpg-carregar-ultima')?.addEventListener('click', () => this.carregarUltimaRpgNoFormulario());

        const criteriosContainer = document.getElementById('rpg-criterios-container');
        if (criteriosContainer) {
            criteriosContainer.addEventListener('click', (e) => {
                const segBtn = e.target.closest('.rpg-seg-btn[data-criterion-id]');
                if (!segBtn || segBtn.disabled) return;
                const criterionId = segBtn.getAttribute('data-criterion-id');
                const val = Number(segBtn.getAttribute('data-val'));
                this.setRpgCriterionScore(criterionId, val);
            });
        }

        const formConquistaProf = document.getElementById('form-conquista-professor');
        if (formConquistaProf) {
            formConquistaProf.addEventListener('submit', (e) => this.submitConquistaProfessor(e));
        }

        const presetsWrap = document.getElementById('conquista-prof-presets');
        if (presetsWrap) {
            presetsWrap.addEventListener('click', (e) => {
                const chip = e.target.closest('.conquista-preset-chip[data-preset-code]');
                if (!chip) return;
                this.applyConquistaPreset(chip.getAttribute('data-preset-code'));
            });
        }

        document.getElementById('btn-upload-conquista-icone')?.addEventListener('click', () => {
            document.getElementById('conquista-prof-icone-file')?.click();
        });

        document.getElementById('conquista-prof-icone-file')?.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            if (file) {
                this.uploadConquistaIconFile(file);
            }
            e.target.value = '';
        });

        document.getElementById('btn-remove-conquista-icone')?.addEventListener('click', () => {
            this.setConquistaIconValue(this.DEFAULT_CONQUISTA_ICON);
        });

        document.getElementById('conquista-prof-icone-texto')?.addEventListener('input', (e) => {
            const raw = String(e.target.value || '').trim();
            this.setConquistaIconValue(raw || this.DEFAULT_CONQUISTA_ICON, { fromTextInput: true });
        });

        document.getElementById('conquista-prof-emoji-picker')?.addEventListener('click', (e) => {
            const btnIcon = e.target.closest('.conquista-emoji-btn');
            if (!btnIcon) return;
            const iconVal = btnIcon.getAttribute('data-icon') || btnIcon.getAttribute('data-emoji') || this.DEFAULT_CONQUISTA_ICON;
            this.setConquistaIconValue(iconVal);
        });
    },

    bindContractEvents() {
        // Formulário Trancar Matrícula
        const formTrancar = document.getElementById('form-trancar-matricula');
        if (formTrancar) {
            formTrancar.addEventListener('submit', (e) => this.submitTrancarMatricula(e));
        }

        const selectMotivoTrancar = document.getElementById('trancar-motivo-select');
        const groupCustomMotivo = document.getElementById('trancar-motivo-custom-group');
        if (selectMotivoTrancar && groupCustomMotivo) {
            selectMotivoTrancar.addEventListener('change', (e) => {
                groupCustomMotivo.style.display = e.target.value === 'Outro' ? 'block' : 'none';
            });
        }

        // Formulário Trocar Plano (Upgrade / Downgrade)
        const formTrocar = document.getElementById('form-trocar-plano');
        if (formTrocar) {
            formTrocar.addEventListener('submit', (e) => this.submitTrocarPlano(e));
        }

        // Listener reativo ao mudar o novo plano no modal de troca
        const selectNovoPlano = document.getElementById('troca-novo-plano-id');
        if (selectNovoPlano) {
            selectNovoPlano.addEventListener('change', (e) => {
                this.updateTrocaPlanoPreview(e.target.value);
            });
        }

        // Formulário Cancelar Matrícula
        const formCancelar = document.getElementById('form-cancelar-matricula');
        if (formCancelar) {
            formCancelar.addEventListener('submit', (e) => this.submitCancelarMatricula(e));
        }

        // Formulário Destrancar Matrícula
        const formDestrancar = document.getElementById('form-destrancar-matricula');
        if (formDestrancar) {
            formDestrancar.addEventListener('submit', (e) => this.submitDestrancarMatricula(e));
        }

        // Formulário Nova Matrícula no Dossiê
        const formNovaMat = document.getElementById('form-nova-matricula-aluno');
        if (formNovaMat) {
            formNovaMat.addEventListener('submit', (e) => this.submitNovaMatricula(e));
        }

        const selectNovaMatPlano = document.getElementById('nova-mat-plano-id');
        if (selectNovaMatPlano) {
            selectNovaMatPlano.addEventListener('change', (e) => {
                const plano = this.planosCache.find(p => p.id == e.target.value);
                if (plano) {
                    document.getElementById('nova-mat-valor').value = parseFloat(plano.valor_mensal).toFixed(2);
                }
            });
        }

        // Formulário Avaliação de Aptidão p/ Próximo Nível (Professor)
        const formAptidao = document.getElementById('form-aptidao-professor');
        if (formAptidao) {
            formAptidao.addEventListener('submit', (e) => this.submitAptidaoProfessor(e));
        }
    },

    formatGeneroDisplay(genero) {
        if (!genero || typeof genero !== 'string') return null;
        const normalized = genero.trim().toLowerCase();
        if (!normalized) return null;
        if (normalized === 'f' || normalized === 'feminino') return 'Feminino';
        if (normalized === 'm' || normalized === 'masculino') return 'Masculino';
        if (normalized === 'o' || normalized === 'outro') return 'Outro';
        return genero.trim();
    },

    getCurrentGraduationSummary(graduacoes = [], avaliacoes = []) {
        const atualGrad = (graduacoes || []).find(g => Number(g.atual) === 1 || g.atual === true) || (graduacoes || [])[0] || null;
        const atualAval = (avaliacoes || [])[0] || null;
        if (atualGrad) {
            const mod = atualGrad.modalidade_nome ? `${atualGrad.modalidade_nome} - ` : '';
            const extraCount = Math.max((avaliacoes || []).length - 1, 0);
            return {
                label: `${mod}${atualGrad.nivel_nome || ''}`.trim(),
                nivelNome: atualGrad.nivel_nome || '',
                color: atualGrad.cor_hex_primaria || '#38bdf8',
                corPrimaria: atualGrad.cor_hex_primaria || '#38bdf8',
                corSecundaria: atualGrad.cor_hex_secundaria || null,
                extraCount
            };
        }
        if (atualAval) {
            const mod = atualAval.modalidade_nome ? `${atualAval.modalidade_nome} - ` : '';
            const extraCount = Math.max((avaliacoes || []).length - 1, 0);
            return {
                label: `${mod}${atualAval.nivel_nome || ''}`.trim(),
                nivelNome: atualAval.nivel_nome || '',
                color: atualAval.cor_hex_primaria || '#38bdf8',
                corPrimaria: atualAval.cor_hex_primaria || '#38bdf8',
                corSecundaria: atualAval.cor_hex_secundaria || null,
                extraCount
            };
        }
        return null;
    },

    updateTabIndicators(faturas = [], avaliacoes = [], graduacoes = []) {
        const finBadge = document.getElementById('dossie-tab-badge-financeiro');
        if (finBadge) {
            const openInvoices = (faturas || []).filter(f => f && (f.status === 'pendente' || f.status === 'atrasado'));
            if (openInvoices.length > 0) {
                const hasOverdue = openInvoices.some(f => f.status === 'atrasado');
                finBadge.textContent = String(openInvoices.length);
                finBadge.classList.toggle('is-danger', hasOverdue);
                finBadge.classList.toggle('is-warning', !hasOverdue);
                finBadge.title = hasOverdue
                    ? `${openInvoices.length} pendência(s) financeira(s) com atraso`
                    : `${openInvoices.length} fatura(s) em aberto`;
                finBadge.setAttribute('aria-label', finBadge.title);
                finBadge.hidden = false;
            } else {
                finBadge.textContent = '';
                finBadge.classList.remove('is-danger', 'is-warning');
                finBadge.hidden = true;
            }
        }

        const gradDot = document.getElementById('dossie-tab-dot-graduacoes');
        if (gradDot) {
            const hasReadyForPromo = (avaliacoes || []).some(av => Number(av.apto) === 1 && Boolean(av.proxima_graduacao));
            const nowMs = Date.now();
            const recentWindowMs = 14 * 24 * 60 * 60 * 1000;
            const hasRecentGrad = (graduacoes || []).some(g => {
                if (!g || !g.data_graduacao) return false;
                const ts = new Date(g.data_graduacao).getTime();
                return Number.isFinite(ts) && (nowMs - ts) <= recentWindowMs && (nowMs - ts) >= 0;
            });
            if (hasReadyForPromo || hasRecentGrad) {
                gradDot.title = hasReadyForPromo
                    ? 'Aluno apto para promoção de graduação'
                    : 'Graduação recente registrada nos últimos 14 dias';
                gradDot.hidden = false;
            } else {
                gradDot.removeAttribute('title');
                gradDot.hidden = true;
            }
        }
    },

    async copyToClipboard(text, buttonEl) {
        if (!text) return;
        let copied = false;
        try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(text);
                copied = true;
            }
        } catch {
            copied = false;
        }
        if (!copied) {
            try {
                const ta = document.createElement('textarea');
                ta.value = text;
                ta.setAttribute('readonly', '');
                ta.style.position = 'fixed';
                ta.style.top = '-9999px';
                document.body.appendChild(ta);
                ta.select();
                copied = document.execCommand('copy');
                document.body.removeChild(ta);
            } catch {
                copied = false;
            }
        }
        if (!copied) {
            UI.showToast('Não foi possível copiar o número.', 'warning');
            return;
        }
        if (buttonEl) {
            if (buttonEl._copyResetTimer) {
                clearTimeout(buttonEl._copyResetTimer);
            }
            const defaultMarkup = `
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                    <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
                </svg>
                <span>Copiar</span>
            `;
            buttonEl.classList.add('is-copied');
            buttonEl.innerHTML = `
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                </svg>
                <span>Copiado</span>
            `;
            buttonEl._copyResetTimer = setTimeout(() => {
                buttonEl.classList.remove('is-copied');
                buttonEl.innerHTML = defaultMarkup;
                buttonEl._copyResetTimer = null;
            }, 2000);
        }
    },

    openMedicalEdit(alunoId) {
        UI.closeModal('modal-dossie');
        if (window.AlunosModule && typeof AlunosModule.openEditModal === 'function') {
            AlunosModule.openEditModal(alunoId, { focusField: 'aluno-tipo-sanguineo' });
        }
    },

    switchTab(tabId) {
        document.querySelectorAll('.dossier-tab-btn').forEach(b => {
            b.classList.remove('active');
            b.setAttribute('aria-selected', 'false');
        });
        document.querySelectorAll('.dossier-tab-content').forEach(c => c.classList.remove('active'));

        const targetBtn = document.querySelector(`.dossier-tab-btn[data-tab="${tabId}"]`);
        const targetContent = document.getElementById(`dossier-tab-${tabId}`);

        if (targetBtn) {
            targetBtn.classList.add('active');
            targetBtn.setAttribute('aria-selected', 'true');
            try {
                targetBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
            } catch {
                // Ignora em ambientes sem scrollIntoView
            }
        }
        if (targetContent) targetContent.classList.add('active');

        const scrollBody = document.querySelector('#modal-dossie .dossier-scroll-body');
        if (scrollBody) scrollBody.scrollTop = 0;

        const tabsWrap = document.getElementById('dossier-tabs-wrap') || document.querySelector('#modal-dossie .dossier-tabs-wrap');
        if (tabsWrap) tabsWrap.classList.remove('is-scrolled');
        this.scheduleTabsScrollSync();
    },

    async openDossier(id) {
        this.currentAlunoId = id;
        this.updateTabIndicators([], [], []);
        this.switchTab('geral');
        UI.openModal('modal-dossie');
        this.scheduleTabsScrollSync();

        const tabGeral = document.getElementById('dossier-tab-geral');
        if (tabGeral) {
            tabGeral.innerHTML = `<div style="text-align: center; padding: 60px;"><div class="spinner"></div> Carregando dossiê 360°...</div>`;
        }

        try {
            const [resAluno, resPlanos] = await Promise.all([
                API.get(`/alunos/${id}`),
                API.get('/planos')
            ]);

            this.planosCache = resPlanos.data || [];
            this.renderDossier(resAluno.data);
        } catch (err) {
            if (tabGeral) {
                tabGeral.innerHTML = `<div style="color: #ef4444; padding: 30px; text-align: center;">Erro ao carregar dados do aluno: ${UI.escapeHtml(err.message)}</div>`;
            }
            UI.showToast('Erro ao abrir dossiê: ' + err.message, 'error');
        }
    },

    renderDossier(data) {
        this.currentData = data;
        const { aluno, graduacoes, avaliacoes = [], matricula, faturas, checkins } = data;
        this.currentMatricula = matricula;

        const isMenor = aluno.idade !== null && aluno.idade < 18;
        const safeAlunoId = Number(aluno.id);
        const formattedNome = window.AlunosModule?.formatNomeDisplay
            ? AlunosModule.formatNomeDisplay(aluno.nome_completo)
            : (aluno.nome_completo || '');
        const encodedAlunoNome = encodeURIComponent(formattedNome).replace(/'/g, '%27');

        // Atualiza cabeçalho enxuto do dossiê com contexto imediato da graduação
        const avatarEl = document.getElementById('dossie-avatar');
        if (avatarEl) {
            const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(formattedNome || 'Aluno')}&background=0284c7&color=fff`;
            avatarEl.src = UI.getSafeImageUrl(aluno.foto_perfil_url, fallbackAvatar);
            avatarEl.title = `Clique para ampliar a foto de ${formattedNome || 'Aluno'}`;
        }
        document.getElementById('dossie-nome').textContent = formattedNome;

        this.updateTabIndicators(faturas || [], avaliacoes || [], graduacoes || []);
        const gradSummary = this.getCurrentGraduationSummary(graduacoes || [], avaliacoes || []);
        let gradMetaHtml = '';
        if (gradSummary) {
            const beltColors = UI.resolveBeltColors(
                gradSummary.nivelNome || gradSummary.label,
                gradSummary.corPrimaria || gradSummary.color,
                gradSummary.corSecundaria
            );
            const dotStyle = beltColors.isBicolor
                ? `background: linear-gradient(135deg, ${beltColors.pColor} 0% 50%, ${beltColors.sColor} 50% 100%);`
                : `background: ${beltColors.pColor};`;
            gradMetaHtml = `
                <span class="dossier-meta-grad" title="Graduação atual">
                    <span class="dossier-meta-grad-dot${beltColors.isBicolor ? ' is-bicolor' : ''}" style="${dotStyle}"></span>
                    <span>Graduação: <strong>${UI.escapeHtml(gradSummary.label)}</strong></span>
                    ${gradSummary.extraCount > 0 ? `<span class="dossier-meta-extra">+${gradSummary.extraCount}</span>` : ''}
                </span>
            `;
        }

        document.getElementById('dossie-meta').innerHTML = `
            <div class="dossier-meta-badges">
                ${UI.renderStatusBadge(aluno.status)}
                ${gradMetaHtml}
                ${isMenor ? '<span class="minor-tag">MENOR</span>' : ''}
            </div>
            <div class="dossier-meta-details tabular-nums">
                <span class="dossier-meta-item">CPF: ${UI.escapeHtml(aluno.cpf || 'Não informado')}</span>
                <span class="dossier-meta-sep" aria-hidden="true">•</span>
                <span class="dossier-meta-item">Cadastro: ${UI.formatDate(aluno.created_at)}</span>
                <span class="dossier-meta-sep" aria-hidden="true">•</span>
                <span class="dossier-meta-item">${aluno.idade !== null ? Number(aluno.idade) + ' anos' : 'Idade não inf.'}</span>
            </div>
        `;

        // Links clicáveis seguros de contato com ações inline e ícones outline 14px
        const phoneRaw = typeof aluno.telefone_whatsapp === 'string' ? aluno.telefone_whatsapp.trim() : '';
        const phoneDigitsRaw = phoneRaw.replace(/\D/g, '');
        const waDigits = phoneDigitsRaw.length >= 10
            ? ((phoneDigitsRaw.length === 10 || phoneDigitsRaw.length === 11) && !phoneDigitsRaw.startsWith('55') ? `55${phoneDigitsRaw}` : phoneDigitsRaw)
            : '';
        const copyPhoneBtnHtml = phoneRaw ? `
            <button type="button" class="dossier-inline-btn dossier-copy-btn" data-copy-value="${UI.escapeHtml(phoneRaw)}" title="Copiar número de WhatsApp" aria-label="Copiar número de WhatsApp">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                    <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
                </svg>
                <span>Copiar</span>
            </button>
        ` : '';
        const whatsappHtml = waDigits
            ? `
                <a href="https://wa.me/${waDigits}" target="_blank" rel="noopener noreferrer" class="dossier-contact-link" title="Abrir conversa no WhatsApp">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
                    </svg>
                    <span>${UI.escapeHtml(phoneRaw)}</span>
                </a>
                ${copyPhoneBtnHtml}
            `
            : (phoneRaw
                ? `<span>${UI.escapeHtml(phoneRaw)}</span>${copyPhoneBtnHtml}`
                : `<span class="dossier-empty-value">Não informado</span>`);

        const emailClean = typeof aluno.email === 'string' ? aluno.email.trim() : '';
        const emailHtml = /^[^\s<>"']+@[^\s<>"']+$/.test(emailClean)
            ? `
                <a href="mailto:${UI.escapeHtml(emailClean)}" class="dossier-contact-link" title="Enviar e-mail">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <rect width="20" height="16" x="2" y="4" rx="2" />
                        <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                    </svg>
                    <span>${UI.escapeHtml(emailClean)}</span>
                </a>
            `
            : (emailClean ? `<span>${UI.escapeHtml(emailClean)}</span>` : `<span class="dossier-empty-value">Não informado</span>`);

        const generoExtenso = this.formatGeneroDisplay(aluno.genero);
        const generoHtml = generoExtenso
            ? `<span>${UI.escapeHtml(generoExtenso)}</span>`
            : `<span class="dossier-empty-value">Não informado</span>`;

        const nascimentoHtml = aluno.data_nascimento
            ? `<span>${UI.formatDate(aluno.data_nascimento)}</span>`
            : `<span class="dossier-empty-value">Não informado</span>`;

        const canEditAluno = !window.AuthModule || AuthModule.can('manage_alunos');
        const tipoSangClean = typeof aluno.tipo_sanguineo === 'string' ? aluno.tipo_sanguineo.trim() : '';
        const tipoSanguineoHtml = tipoSangClean
            ? `<span class="dossier-blood-badge">${UI.escapeHtml(tipoSangClean)}</span>`
            : `
                <span class="dossier-empty-value">Não informado</span>
                ${canEditAluno ? `
                    <button type="button" class="dossier-inline-action dossier-open-medical-btn" data-aluno-id="${safeAlunoId}" title="Adicionar tipo sanguíneo na ficha médica">
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M5 12h14" />
                            <path d="M12 5v14" />
                        </svg>
                        <span>Adicionar</span>
                    </button>
                ` : ''}
            `;

        const emergNome = typeof aluno.contato_emergencia_nome === 'string' ? aluno.contato_emergencia_nome.trim() : '';
        const emergFone = typeof aluno.contato_emergencia_fone === 'string' ? aluno.contato_emergencia_fone.trim() : '';
        let emergenciaHtml = `<span class="dossier-empty-value">—</span>`;
        if (emergNome && emergFone) {
            emergenciaHtml = `<span>${UI.escapeHtml(emergNome)} (${UI.escapeHtml(emergFone)})</span>`;
        } else if (emergNome) {
            emergenciaHtml = `<span>${UI.escapeHtml(emergNome)}</span>`;
        } else if (emergFone) {
            emergenciaHtml = `<span>${UI.escapeHtml(emergFone)}</span>`;
        }

        // TAB 1: GERAL & SAÚDE
        const canConquista = !window.AuthModule || AuthModule.can('manage_conquistas') || AuthModule.can('promote_faixas');
        const canDeleteAluno = !window.AuthModule || AuthModule.can('delete_alunos');
        document.getElementById('dossier-tab-geral').innerHTML = `
            ${(canEditAluno || canConquista) ? `
                <div class="dossier-quick-actions">
                    ${canEditAluno ? `
                        <button type="button" class="dossier-action-btn dossier-action-primary"
                            onclick="UI.closeModal('modal-dossie'); AlunosModule.openEditModal(${safeAlunoId})">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                                <path d="m15 5 4 4" />
                            </svg>
                            <span>Editar Dados</span>
                        </button>
                    ` : ''}
                    ${canConquista ? `
                        <button type="button" class="dossier-action-btn dossier-action-amber"
                            onclick="AlunoDetalhesModule.openModalConquistaProfessor(${safeAlunoId})">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
                                <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
                                <path d="M4 22h16" />
                                <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
                                <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
                                <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
                            </svg>
                            <span>Conquista de Luta</span>
                        </button>
                    ` : ''}
                </div>
            ` : ''}

            <div class="dossier-info-grid">
                <div class="stat-card dossier-info-card">
                    <div class="stat-title">Dados de Contato</div>
                    <div class="dossier-info-list">
                        <div class="dossier-info-row">
                            <span class="dossier-info-label">WhatsApp:</span>
                            <div class="dossier-info-value">${whatsappHtml}</div>
                        </div>
                        <div class="dossier-info-row">
                            <span class="dossier-info-label">E-mail:</span>
                            <div class="dossier-info-value">${emailHtml}</div>
                        </div>
                        <div class="dossier-info-row">
                            <span class="dossier-info-label">Gênero:</span>
                            <div class="dossier-info-value">${generoHtml}</div>
                        </div>
                        <div class="dossier-info-row">
                            <span class="dossier-info-label">Nascimento:</span>
                            <div class="dossier-info-value">${nascimentoHtml}</div>
                        </div>
                    </div>
                </div>

                <div class="stat-card dossier-info-card">
                    <div class="stat-title">Ficha Médica &amp; Emergência</div>
                    <div class="dossier-info-list">
                        <div class="dossier-info-row">
                            <span class="dossier-info-label">Tipo Sanguíneo:</span>
                            <div class="dossier-info-value">${tipoSanguineoHtml}</div>
                        </div>
                        <div class="dossier-info-row">
                            <span class="dossier-info-label">Emergência:</span>
                            <div class="dossier-info-value">${emergenciaHtml}</div>
                        </div>
                        <div class="dossier-info-row dossier-info-row-block">
                            <span class="dossier-info-label">Histórico / Restrições:</span>
                            <div class="dossier-medical-notes">
                                ${UI.escapeHtml(aluno.observacoes_medicas || 'Nenhuma restrição médica ou lesão reportada.')}
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            ${isMenor ? `
                <div class="stat-card dossier-info-card" style="border-color: rgba(245, 158, 11, 0.4); margin-bottom: 12px;">
                    <div class="stat-title" style="color: var(--accent);">Responsável Legal (Obrigatório p/ Menor de Idade)</div>
                    <div class="dossier-resp-grid">
                        <div class="dossier-info-row">
                            <span class="dossier-info-label">Nome:</span>
                            <span class="dossier-info-value">${aluno.responsavel_nome ? UI.escapeHtml(aluno.responsavel_nome) : '<span class="dossier-empty-value">—</span>'}</span>
                        </div>
                        <div class="dossier-info-row">
                            <span class="dossier-info-label">CPF:</span>
                            <span class="dossier-info-value" style="white-space: nowrap;">${aluno.responsavel_cpf ? UI.escapeHtml(aluno.responsavel_cpf) : '<span class="dossier-empty-value">Não informado</span>'}</span>
                        </div>
                        <div class="dossier-info-row">
                            <span class="dossier-info-label">Telefone:</span>
                            <span class="dossier-info-value">${aluno.responsavel_telefone ? UI.escapeHtml(aluno.responsavel_telefone) : '<span class="dossier-empty-value">—</span>'}</span>
                        </div>
                    </div>
                </div>
            ` : ''}

            <div class="dossier-account-footer">
                <div class="dossier-account-footer-head">
                    <div>
                        <strong>Ações de Conta &amp; Segurança</strong>
                        <span>Acesso ao portal e gerenciamento sensível do cadastro.</span>
                    </div>
                </div>
                <div class="dossier-account-actions">
                    <button type="button" class="dossier-action-btn dossier-action-neutral"
                        onclick="AlunosModule.openResetSenhaModal(${safeAlunoId}, '${encodedAlunoNome}')">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" />
                            <circle cx="16.5" cy="7.5" r=".5" fill="currentColor" />
                        </svg>
                        <span>Resetar Senha</span>
                    </button>
                    ${canDeleteAluno ? `
                        <button type="button" class="dossier-action-btn dossier-action-danger"
                            onclick="AlunoDetalhesModule.toggleDeleteConfirm(true)">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="M3 6h18" />
                                <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                                <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                                <line x1="10" x2="10" y1="11" y2="17" />
                                <line x1="14" x2="14" y1="11" y2="17" />
                            </svg>
                            <span>Excluir Cadastro</span>
                        </button>
                    ` : ''}
                </div>
                ${canDeleteAluno ? `
                    <div class="dossier-danger-confirm" id="dossier-danger-confirm" hidden>
                        <div class="dossier-danger-confirm-text">
                            <strong>Confirmar envio para a Lixeira?</strong>
                            <span>Mover o cadastro de <strong>${UI.escapeHtml(formattedNome)}</strong> para a Lixeira remove o aluno da lista principal, mas permite restauração posterior.</span>
                        </div>
                        <div class="dossier-danger-confirm-actions">
                            <button type="button" class="btn btn-secondary btn-sm" onclick="AlunoDetalhesModule.toggleDeleteConfirm(false)">
                                Cancelar
                            </button>
                            <button type="button" id="btn-confirm-delete-aluno-dossie" class="btn btn-danger btn-sm"
                                onclick="AlunoDetalhesModule.confirmDeleteAluno(${safeAlunoId}, '${encodedAlunoNome}')">
                                Confirmar envio para Lixeira
                            </button>
                        </div>
                    </div>
                ` : ''}
            </div>
        `;

        // TAB 2: GRADUAÇÕES (SEÇÕES COLAPSÁVEIS & PRAJIED BICOLOR)
        const canPromote = !window.AuthModule || AuthModule.can('promote_faixas');
        let avaliacoesInnerHtml = '';
        if (avaliacoes.length === 0) {
            avaliacoesInnerHtml = `
                <div style="background: rgba(30, 41, 59, 0.4); border: 1px dashed var(--border-color); border-radius: 12px; padding: 20px; text-align: center;">
                    <div style="font-size: 14px; font-weight: 600; color: var(--text-main); margin-bottom: 4px;">Nenhuma graduação ativa registrada</div>
                    <div style="font-size: 12px; color: var(--text-muted); margin-bottom: 14px;">Efetive uma matrícula ou lance a graduação inicial para habilitar as avaliações técnicas.</div>
                    <button class="btn btn-primary btn-sm" onclick="AlunosModule.openPromoModal(${safeAlunoId}, '${encodedAlunoNome}')">
                        Lançar Graduação Inicial
                    </button>
                </div>
            `;
        } else {
            avaliacoesInnerHtml = `
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; flex-wrap: wrap; gap: 10px;">
                    <div style="font-size: 12px; color: var(--text-muted);">Toque no card para abrir a ficha de avaliação e pontuar os requisitos.</div>
                    <button type="button" class="btn btn-secondary btn-sm" onclick="AlunosModule.openPromoModal(${safeAlunoId}, '${encodedAlunoNome}')">
                        + Nova Graduação Manual
                    </button>
                </div>

                <div class="dossier-eval-grid">
                    ${avaliacoes.map(av => {
                        const isApto = av.apto === 1;
                        const pct = Number(av.percentual_obtido || 0);
                        const minPct = Number(av.porcentagem_minima || 70);
                        const safeModId = Number(av.modalidade_id);
                        const safeNivelId = Number(av.graduacao_nivel_id);
                        const safeAlunoGradId = Number(av.aluno_graduacao_id) || 0;
                        const hasNextBelt = !!av.proxima_graduacao;
                        const podeRetroceder = canPromote && Boolean(av.pode_retroceder) && Boolean(av.graduacao_anterior_retrocesso);
                        const retroNome = av.graduacao_anterior_retrocesso?.nome || '';
                        const avColors = UI.resolveBeltColors(av.nivel_nome, av.cor_hex_primaria, av.cor_hex_secundaria);

                        return `
                            <div class="stat-card" style="cursor: pointer; padding: 14px; border-left: 4px solid ${avColors.pColor}; transition: transform 0.2s, box-shadow 0.2s; position: relative;"
                                 onclick="AlunoDetalhesModule.openModalAvaliacao(${safeAlunoId}, ${safeModId}, ${safeNivelId})"
                                 title="Clique na faixa para lançar notas e avaliar">
                                <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; flex-wrap: wrap; margin-bottom: 10px;">
                                    <div style="min-width: 0;">
                                        <span style="font-size: 11px; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.5px;">${UI.escapeHtml(av.modalidade_nome)}</span>
                                        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 4px;">
                                            ${UI.renderBeltBadge(av.nivel_nome, av.cor_hex_primaria, av.cor_hex_secundaria)}
                                            <span style="font-weight: 700; font-size: 14px; color: #ffffff;">${UI.escapeHtml(av.nivel_nome)}</span>
                                        </div>
                                    </div>
                                    <div>
                                        ${isApto 
                                            ? `<span class="badge-status ativo" style="font-size: 11px; font-weight: 700;">Apto (${pct}%)</span>` 
                                            : `<span class="badge-status pendente" style="font-size: 11px;">Em Evolução (${pct}%)</span>`
                                        }
                                    </div>
                                </div>

                                <!-- Barra de Progresso / Porcentagem -->
                                <div style="margin-bottom: 10px;">
                                    <div style="display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 4px;">
                                        <span style="color: var(--text-muted);">Aproveitamento dos Requisitos</span>
                                        <span style="font-weight: 700; color: ${isApto ? '#10b981' : '#38bdf8'};">${pct}% <span style="font-weight: 400; color: var(--text-muted);">(Mín: ${minPct}%)</span></span>
                                    </div>
                                    <div style="width: 100%; height: 7px; background: rgba(255,255,255,0.08); border-radius: 999px; overflow: hidden;">
                                        <div style="width: ${Math.min(pct, 100)}%; height: 100%; background: ${isApto ? 'linear-gradient(90deg, #10b981, #059669)' : 'linear-gradient(90deg, #38bdf8, #2563eb)'}; border-radius: 999px; transition: width 0.3s;"></div>
                                    </div>
                                </div>

                                <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 12px; color: var(--text-secondary); border-top: 1px solid rgba(255,255,255,0.06); padding-top: 10px; margin-top: 10px;">
                                    <div>
                                        <strong>${Number(av.total_itens) || 0}</strong> requisitos • ${Number(av.total_pontos_obtidos) || 0}/${Number(av.total_pontos_possiveis) || ((Number(av.total_itens) || 0) * 5)} pts
                                    </div>
                                    <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                                        <button type="button" class="btn btn-secondary btn-sm" style="padding: 6px 12px; min-height: 36px; font-size: 12px;"
                                            onclick="event.stopPropagation(); AlunoDetalhesModule.openModalAvaliacao(${safeAlunoId}, ${safeModId}, ${safeNivelId})">
                                            Lançar Notas
                                        </button>
                                        ${isApto && hasNextBelt ? `
                                            <button type="button" class="btn btn-success btn-sm" style="padding: 6px 12px; min-height: 36px; font-size: 12px; font-weight: 700;"
                                                onclick="event.stopPropagation(); AlunoDetalhesModule.openModalAvaliacao(${safeAlunoId}, ${safeModId}, ${safeNivelId})">
                                                Promover
                                            </button>
                                        ` : ''}
                                        ${podeRetroceder ? `
                                            <button type="button" class="btn btn-secondary btn-sm" style="padding: 6px 11px; min-height: 36px; font-size: 12px; color: #f59e0b; border-color: rgba(245, 158, 11, 0.35);"
                                                title="${UI.escapeHtml(`Desfazer promoção e retroceder para "${retroNome}"`)}"
                                                onclick="event.stopPropagation(); AlunoDetalhesModule.retrocederGraduacao(${safeAlunoId}, ${safeModId}, ${safeAlunoGradId})">
                                                ↩ Retroceder
                                            </button>
                                        ` : ''}
                                    </div>
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            `;
        }

        const avaliacoesSectionHtml = `
            <details class="dossier-collapsible" open>
                <summary class="dossier-collapsible-summary">
                    <span class="dossier-collapsible-title">Avaliações Técnicas &amp; Faixa Atual</span>
                    <span class="dossier-collapsible-right">
                        <span class="dossier-collapsible-pill">${avaliacoes.length} ativa(s)</span>
                        <span class="dossier-collapsible-chevron" aria-hidden="true">▾</span>
                    </span>
                </summary>
                <div class="dossier-collapsible-body">
                    ${avaliacoesInnerHtml}
                </div>
            </details>
        `;

        const gradTimelineInner = graduacoes.length === 0 ? `
            <div style="text-align: center; padding: 20px; color: var(--text-muted); font-size: 13px;">
                Nenhum histórico anterior registrado.
            </div>
        ` : `
            <div class="timeline">
                ${graduacoes.map(g => {
                    const canRollbackItem = canPromote && g.atual && Boolean(g.pode_retroceder) && Boolean(g.graduacao_anterior_retrocesso);
                    const rollbackTargetNome = g.graduacao_anterior_retrocesso?.nome || '';
                    const beltDotColors = UI.resolveBeltColors(g.nivel_nome, g.cor_hex_primaria, g.cor_hex_secundaria);
                    const dotStyle = beltDotColors.isBicolor
                        ? `border-color: ${beltDotColors.pColor}; background: repeating-linear-gradient(135deg, ${beltDotColors.pColor} 0px, ${beltDotColors.pColor} 4px, ${beltDotColors.sColor} 4px, ${beltDotColors.sColor} 8px);`
                        : `border-color: ${beltDotColors.pColor};`;
                    return `
                    <div class="timeline-item">
                        <div class="timeline-dot" style="${dotStyle}"></div>
                        <div class="timeline-card">
                            <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 8px 12px;">
                                <div style="min-width: 0; flex: 1;">
                                    <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 4px;">
                                        ${UI.renderBeltBadge(g.nivel_nome, g.cor_hex_primaria, g.cor_hex_secundaria)}
                                        ${g.atual ? '<span class="badge-status ativo" style="font-size: 10px; padding: 2px 6px;">Atual</span>' : ''}
                                    </div>
                                    <div style="font-size: 13px; font-weight: 600; color: var(--text-main);">${UI.escapeHtml(g.modalidade_nome)}</div>
                                    <div style="font-size: 12px; color: var(--text-muted); margin-top: 4px;">
                                        Avaliador: <strong>${UI.escapeHtml(g.professor_avaliador || 'Não Informado')}</strong>
                                    </div>
                                    ${g.observacoes ? `<div style="font-size: 12px; margin-top: 6px; font-style: italic; color: var(--text-secondary); word-break: break-word;">${UI.escapeHtml(g.observacoes)}</div>` : ''}
                                </div>
                                <div style="display: flex; flex-direction: column; align-items: flex-end; gap: 6px;">
                                    <div style="text-align: right; font-family: var(--font-mono); font-size: 12px; color: var(--text-muted); white-space: nowrap;">
                                        ${UI.formatDate(g.data_graduacao)}
                                    </div>
                                    ${canRollbackItem ? `
                                        <button type="button" class="btn btn-secondary btn-sm" style="padding: 4px 10px; font-size: 11px; color: #f59e0b; border-color: rgba(245, 158, 11, 0.35);"
                                            title="${UI.escapeHtml(`Desfazer promoção e retroceder para "${rollbackTargetNome}"`)}"
                                            onclick="AlunoDetalhesModule.retrocederGraduacao(${safeAlunoId}, ${Number(g.modalidade_id)}, ${Number(g.id)})">
                                            ↩ Retroceder
                                        </button>
                                    ` : ''}
                                </div>
                            </div>
                        </div>
                    </div>
                `;
                }).join('')}
            </div>
        `;

        const gradTimelineHtml = `
            <details class="dossier-collapsible"${avaliacoes.length === 0 ? ' open' : ''}>
                <summary class="dossier-collapsible-summary">
                    <span class="dossier-collapsible-title">Histórico de Graduações</span>
                    <span class="dossier-collapsible-right">
                        <span class="dossier-collapsible-pill">${graduacoes.length} registro(s)</span>
                        <span class="dossier-collapsible-chevron" aria-hidden="true">▾</span>
                    </span>
                </summary>
                <div class="dossier-collapsible-body">
                    ${gradTimelineInner}
                </div>
            </details>
        `;

        document.getElementById('dossier-tab-graduacoes').innerHTML = avaliacoesSectionHtml + gradTimelineHtml;

        // TAB 3: MATRÍCULA & HISTÓRICO FINANCEIRO
        let contractActionsHtml = '';
        let contractAlertHtml = '';
        const latestPaidInvoice = (faturas || []).find(f => f && f.status === 'pago') || null;
        const paidInfoSuffix = latestPaidInvoice
            ? ` Última mensalidade paga: ${UI.escapeHtml(latestPaidInvoice.competencia)} (${UI.formatCurrency(latestPaidInvoice.valor_original)}).`
            : '';
        const alunoAtivoSuffix = String(aluno.status || '').toLowerCase() === 'ativo'
            ? ' O cadastro geral do aluno permanece ATIVO.'
            : '';
        const matStatus = matricula ? String(matricula.status || '').trim().toLowerCase() : '';

        if (matricula && matStatus === 'ativa') {
            const safeMatId = Number(matricula.id);
            const safePlanoId = Number(matricula.plano_id);
            const encodedPlanoNome = encodeURIComponent(matricula.plano_nome || '').replace(/'/g, '%27');
            if (String(aluno.status || '').toLowerCase() !== 'ativo') {
                contractAlertHtml = `
                    <div class="dossier-contract-status-note is-warning">
                        <strong>Contrato ativo com cadastro ${UI.escapeHtml(String(aluno.status || 'inativo').toUpperCase())}:</strong>
                        <span>Este plano segue vigente, mas o perfil do aluno está marcado como ${UI.escapeHtml(aluno.status || 'inativo')}.</span>
                    </div>
                `;
            }
            contractActionsHtml = `
                <div class="dossier-actions-row">
                    <button class="btn btn-secondary btn-sm" onclick="AlunoDetalhesModule.openModalTrocarPlano(${safeMatId}, ${safePlanoId}, decodeURIComponent('${encodedPlanoNome}'), ${Number(matricula.valor_acordado) || 0})">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#38bdf8" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>
                        <span>Trocar Plano</span>
                    </button>
                    <button class="btn btn-secondary btn-sm" style="color: #f59e0b; border-color: rgba(245, 158, 11, 0.3);" onclick="AlunoDetalhesModule.openModalTrancarMatricula(${safeMatId})">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><rect width="4" height="8" x="9" y="8" rx="1"/><rect width="4" height="8" x="15" y="8" rx="1"/></svg>
                        <span>Trancar Matrícula</span>
                    </button>
                    <button class="btn btn-secondary btn-sm" style="color: #ef4444; border-color: rgba(239, 68, 68, 0.3);" onclick="AlunoDetalhesModule.openModalCancelarMatricula(${safeMatId})">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
                        <span>Cancelar Contrato</span>
                    </button>
                </div>
            `;
        } else if (matricula && matStatus === 'trancada') {
            const safeMatId = Number(matricula.id);
            contractAlertHtml = `
                <div class="dossier-contract-status-note is-warning">
                    <strong>Matrícula Trancada:</strong>
                    <span>${UI.escapeHtml(matricula.motivo_cancelamento_trancamento || 'Motivo não especificado')}.${paidInfoSuffix}${alunoAtivoSuffix}</span>
                    ${matricula.data_retorno_prevista ? `<div style="font-size: 11.5px; margin-top: 4px;">Retorno previsto: <strong>${UI.formatDate(matricula.data_retorno_prevista)}</strong></div>` : ''}
                </div>
            `;
            contractActionsHtml = `
                <div class="dossier-actions-row">
                    <button class="btn btn-success btn-sm" onclick="AlunoDetalhesModule.openModalDestrancar(${safeMatId})">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                        <span>Destrancar / Reativar</span>
                    </button>
                    <button class="btn btn-secondary btn-sm" style="color: #ef4444; border-color: rgba(239, 68, 68, 0.3);" onclick="AlunoDetalhesModule.openModalCancelarMatricula(${safeMatId})">
                        <span>Cancelar Definitivamente</span>
                    </button>
                </div>
            `;
        } else if (matricula) {
            const motivo = matricula.motivo_cancelamento_trancamento
                ? `Motivo: ${UI.escapeHtml(matricula.motivo_cancelamento_trancamento)}.`
                : 'Contrato anterior encerrado e sem cobrança recorrente ativa.';
            contractAlertHtml = `
                <div class="dossier-contract-status-note is-info">
                    <strong>Matrícula ${UI.escapeHtml(matStatus.toUpperCase())}:</strong>
                    <span>${motivo}${paidInfoSuffix}${alunoAtivoSuffix}</span>
                </div>
            `;
            contractActionsHtml = `
                <div class="dossier-actions-row" style="justify-content: flex-end;">
                    <button class="btn btn-primary btn-sm" onclick="AlunoDetalhesModule.openModalNovaMatricula(${safeAlunoId})">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/></svg>
                        <span>Contratar Novo Plano</span>
                    </button>
                </div>
            `;
        } else {
            contractAlertHtml = `
                <div class="dossier-contract-status-note is-muted">
                    <strong>Sem contrato/matrícula ativa:</strong>
                    <span>Este aluno não possui plano recorrente vinculado no momento.${paidInfoSuffix}${alunoAtivoSuffix}</span>
                </div>
            `;
            contractActionsHtml = `
                <div class="dossier-actions-row" style="justify-content: flex-end;">
                    <button class="btn btn-primary btn-sm" onclick="AlunoDetalhesModule.openModalNovaMatricula(${safeAlunoId})">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/></svg>
                        <span>Contratar Novo Plano</span>
                    </button>
                </div>
            `;
        }

        const statusColors = { pago: '#10b981', pendente: '#f59e0b', atrasado: '#ef4444', cancelado: '#94a3b8' };
        const fatHtml = faturas.length === 0 ? `
            <div style="text-align: center; padding: 30px; color: var(--text-muted);">Nenhuma fatura registrada.</div>
        ` : `
            <div class="table-responsive dossier-desktop-table">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th>Competência</th>
                            <th>Vencimento</th>
                            <th>Valor</th>
                            <th>Status</th>
                            <th>Ações</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${faturas.map(f => `
                            <tr>
                                <td style="font-family: var(--font-mono); font-weight: 700;">${UI.escapeHtml(f.competencia)}</td>
                                <td>${UI.formatDate(f.data_vencimento)}</td>
                                <td style="font-weight: 700;">${UI.formatCurrency(f.valor_original)}</td>
                                <td>
                                    <span style="color: ${statusColors[f.status] || '#94a3b8'}; font-weight: 700; text-transform: uppercase; font-size: 11px;">
                                        ${UI.escapeHtml(f.status)}
                                    </span>
                                </td>
                                <td>
                                    ${f.status !== 'pago' && f.status !== 'cancelado' ? `
                                        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                                            <button class="btn btn-success" style="padding: 6px 12px; font-size: 11px;" onclick="AlunoDetalhesModule.darBaixaFatura(${Number(f.id)})">
                                                Confirmar Pagamento
                                            </button>
                                            <button class="btn btn-secondary" style="padding: 6px 10px; font-size: 11px; color: #38bdf8; border-color: rgba(56, 189, 248, 0.35);" onclick="PlanosModule.abrirModalLinkCartao(${Number(f.id)})" title="Gerar e enviar link de pagamento no cartão">
                                                Link Cartão
                                            </button>
                                            ${f.asaas_payment_id ? `<span class="fatura-gateway-pending" title="Cobrança aberta no gateway Asaas">Asaas</span>` : ''}
                                        </div>
                                    ` : (f.status === 'pago' ? `
                                        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                                            <span class="fatura-origem-badge ${f.origem_pagamento === 'online' ? 'origem-online' : 'origem-manual'}">
                                                ${f.origem_pagamento === 'online' ? 'Gateway' : 'Manual'} • ${UI.escapeHtml(String(f.metodo_pagamento || 'Pago').replace(/_/g, ' '))}
                                            </span>
                                            ${f.origem_pagamento !== 'online' && String(window.AuthModule?.currentUser?.cargo || '').toLowerCase() === 'admin' ? `
                                                <button type="button" class="btn btn-secondary" style="padding: 3px 8px; font-size: 11px;" onclick="PlanosModule.reabrirFaturaManual(${Number(f.id)})" title="Desfazer baixa manual e reabrir cobrança">
                                                    Reabrir
                                                </button>
                                            ` : ''}
                                        </div>
                                    ` : `
                                        <span style="font-size: 11px; color: var(--text-muted);">Cancelada</span>
                                    `)}
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
            <div class="dossier-mobile-list">
                ${faturas.map(f => `
                    <div class="dossier-mobile-card">
                        <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
                            <span style="font-family: var(--font-mono); font-weight: 700; color: #ffffff; font-size: 14px;">${UI.escapeHtml(f.competencia)}</span>
                            <span style="color: ${statusColors[f.status] || '#94a3b8'}; font-weight: 700; text-transform: uppercase; font-size: 11px;">
                                ${UI.escapeHtml(f.status)}
                            </span>
                        </div>
                        <div style="display: flex; justify-content: space-between; align-items: baseline; gap: 8px;">
                            <span style="font-size: 12px; color: var(--text-muted);">Venc.: ${UI.formatDate(f.data_vencimento)}</span>
                            <strong style="font-size: 16px; color: #38bdf8;">${UI.formatCurrency(f.valor_original)}</strong>
                        </div>
                        ${f.status !== 'pago' && f.status !== 'cancelado' ? `
                            <div style="display: flex; flex-direction: column; gap: 6px;">
                                <button class="btn btn-success btn-sm" style="width: 100%; min-height: 40px; justify-content: center;" onclick="AlunoDetalhesModule.darBaixaFatura(${Number(f.id)})">
                                    Confirmar Pagamento${f.asaas_payment_id ? ' (Asaas aberto)' : ''}
                                </button>
                                <button class="btn btn-secondary btn-sm" style="width: 100%; min-height: 36px; justify-content: center; color: #38bdf8; border-color: rgba(56, 189, 248, 0.35);" onclick="PlanosModule.abrirModalLinkCartao(${Number(f.id)})">
                                    Enviar Link Cartão
                                </button>
                            </div>
                        ` : (f.status === 'pago' ? `
                            <div style="font-size: 11.5px; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
                                <span class="fatura-origem-badge ${f.origem_pagamento === 'online' ? 'origem-online' : 'origem-manual'}">
                                    ${f.origem_pagamento === 'online' ? 'Gateway' : 'Manual'} • ${UI.escapeHtml(String(f.metodo_pagamento || 'Pago').replace(/_/g, ' '))}
                                </span>
                                ${f.origem_pagamento !== 'online' && String(window.AuthModule?.currentUser?.cargo || '').toLowerCase() === 'admin' ? `
                                    <button type="button" class="btn btn-secondary btn-sm" style="padding: 4px 10px; font-size: 11px;" onclick="PlanosModule.reabrirFaturaManual(${Number(f.id)})">
                                        Reabrir
                                    </button>
                                ` : ''}
                            </div>
                        ` : `
                            <div style="font-size: 11.5px; color: var(--text-muted);">Forma: Cancelada</div>
                        `)}
                    </div>
                `).join('')}
            </div>
        `;

        document.getElementById('dossier-tab-financeiro').innerHTML = `
            <div class="stat-card" style="padding: 16px; margin-bottom: 18px;">
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;">
                    <div class="stat-title" style="margin: 0; font-size: 13px; text-transform: uppercase; letter-spacing: 0.5px;">Contrato / Matrícula Atual</div>
                    ${matricula ? UI.renderStatusBadge(matricula.status) : '<span class="badge-status inativo">Sem Contrato</span>'}
                </div>
                <div class="dossier-contract-grid">
                    <div><span style="font-size: 11px; color: var(--text-muted); display: block;">Plano:</span><strong style="color: var(--text-main); font-size: 14px;">${matricula ? UI.escapeHtml(matricula.plano_nome) : 'Nenhum'}</strong></div>
                    <div><span style="font-size: 11px; color: var(--text-muted); display: block;">Valor Acordado:</span><strong style="color: #38bdf8; font-size: 14px;">${matricula ? UI.formatCurrency(matricula.valor_acordado) : '-'}</strong></div>
                    <div><span style="font-size: 11px; color: var(--text-muted); display: block;">Forma de Pagamento:</span><strong>${matricula ? `${UI.escapeHtml(window.PlanosModule ? PlanosModule.formatFormaPagamentoLabel(matricula.forma_pagamento_preferida) : (matricula.forma_pagamento_preferida || 'PIX'))}${Number(matricula.debito_recorrente) === 1 ? ' (Débito Recorrente)' : ''}` : '-'}</strong></div>
                    <div><span style="font-size: 11px; color: var(--text-muted); display: block;">Vencimento:</span><strong>Dia ${matricula ? Number(matricula.dia_vencimento) : '-'}</strong></div>
                    <div><span style="font-size: 11px; color: var(--text-muted); display: block;">Início:</span><span>${matricula ? UI.formatDate(matricula.data_inicio) : '-'}</span></div>
                </div>
                ${contractAlertHtml}
                ${contractActionsHtml}
            </div>
            <h4 style="font-family: var(--font-heading); margin-bottom: 10px;">Histórico de Mensalidades</h4>
            <div class="table-card">${fatHtml}</div>
        `;

        // TAB 4: PRESENÇAS / CHECK-INS COM CALENDÁRIO MENSAL
        this.initPresencasCalendar(data);
        this.renderPresencasTab(safeAlunoId);

        // TAB 5: AVALIAÇÃO TÉCNICA GAMIFICADA (ESTILO RPG - MUAY THAI)
        this.rpgExpandedEvalId = null;
        const rpgHistInit = data.avaliacao_rpg?.historico || [];
        this.rpgCompareId = rpgHistInit[1] ? Number(rpgHistInit[1].id) : null;
        this.renderDesempenhoRpgTab(data, safeAlunoId, encodedAlunoNome);
        this.scheduleTabsScrollSync();
    },

    onChangeRpgCompare(compareIdStr) {
        this.rpgCompareId = compareIdStr ? Number(compareIdStr) : null;
        if (!this.currentData) return;
        const safeAlunoId = Number(this.currentData.aluno?.id || this.currentAlunoId);
        const encodedAlunoNome = encodeURIComponent(this.currentData.aluno?.nome_completo || 'Aluno').replace(/'/g, '%27');
        this.renderDesempenhoRpgTab(this.currentData, safeAlunoId, encodedAlunoNome);
    },

    toggleRpgEvalDetails(evalId) {
        const numId = Number(evalId);
        this.rpgExpandedEvalId = this.rpgExpandedEvalId === numId ? null : numId;
        if (!this.currentData) return;
        const safeAlunoId = Number(this.currentData.aluno?.id || this.currentAlunoId);
        const encodedAlunoNome = encodeURIComponent(this.currentData.aluno?.nome_completo || 'Aluno').replace(/'/g, '%27');
        this.renderDesempenhoRpgTab(this.currentData, safeAlunoId, encodedAlunoNome);
    },

    openRpgStatusCard() {
        if (!this.currentData || typeof window.RpgAvaliacaoUI === 'undefined') return;
        const rpgHist = (this.currentData.avaliacao_rpg && Array.isArray(this.currentData.avaliacao_rpg.historico))
            ? this.currentData.avaliacao_rpg.historico
            : (this.currentData.avaliacoes_desempenho || []).filter(d => d.is_rpg || d.modelo_avaliacao === 'rpg');
        const atual = rpgHist[0] || null;
        if (!atual) {
            UI.showToast('Registre uma avaliação RPG antes de gerar o card.', 'warning');
            return;
        }
        let anterior = null;
        if (this.rpgCompareId) {
            anterior = rpgHist.find(h => Number(h.id) === Number(this.rpgCompareId) && Number(h.id) !== Number(atual.id)) || null;
        }
        const aluno = this.currentData.aluno || {};
        const grads = Array.isArray(this.currentData.graduacoes) ? this.currentData.graduacoes : [];
        const gradAtiva = grads.find(g => (g.atual === 1 || g.atual === true) && (g.modalidade_nome || '').toLowerCase().includes('muay'))
            || grads.find(g => g.atual === 1 || g.atual === true)
            || grads[0]
            || null;
        const gradNome = gradAtiva
            ? `${gradAtiva.modalidade_nome ? gradAtiva.modalidade_nome + ' • ' : ''}${gradAtiva.nivel_nome || 'Atleta'}`
            : 'Muay Thai • Atleta';

        window.RpgAvaliacaoUI.openStatusCardModal({
            alunoNome: aluno.nome_completo || 'Atleta',
            fotoUrl: aluno.foto_perfil_url || null,
            graduacaoNome: gradNome,
            corPrimaria: gradAtiva?.cor_hex_primaria || '#ffffff',
            corSecundaria: gradAtiva?.cor_hex_secundaria || '#0f172a',
            atual,
            anterior,
            academiaNome: 'PRO COMBATE'
        });
    },

    renderDesempenhoRpgTab(data, safeAlunoId, encodedAlunoNome) {
        const desTabEl = document.getElementById('dossier-tab-desempenho');
        if (!desTabEl) return;

        const rpgUI = window.RpgAvaliacaoUI;
        const desList = data.avaliacoes_desempenho || [];
        const rpgHistory = (data.avaliacao_rpg && Array.isArray(data.avaliacao_rpg.historico))
            ? data.avaliacao_rpg.historico
            : desList.filter(d => d.is_rpg || d.modelo_avaliacao === 'rpg');

        const atual = rpgHistory[0] || null;
        let anterior = null;
        if (this.rpgCompareId) {
            anterior = rpgHistory.find(h => Number(h.id) === Number(this.rpgCompareId) && (!atual || Number(h.id) !== Number(atual.id))) || null;
        } else if (rpgHistory[1] && this.rpgCompareId === undefined) {
            anterior = rpgHistory[1];
        }

        const deltas = atual && anterior && rpgUI ? rpgUI.computeDeltas(atual, anterior) : null;
        const requisitosExame = data.avaliacao_rpg?.requisitos_exame || null;
        const canGrantConquista = !window.AuthModule || AuthModule.can('manage_conquistas') || AuthModule.can('promote_faixas');

        const rpgToolbarHtml = `
            <div class="dossier-rpg-toolbar">
                <div class="dossier-rpg-toolbar-info">
                    <strong>Painel de Desempenho RPG</strong>
                    <span>Atributos técnicos consolidados em 5 pilares (0–20 pts).</span>
                </div>
                <div class="dossier-rpg-toolbar-actions">
                    ${atual && rpgUI ? `
                        <button type="button" class="btn btn-secondary btn-sm" onclick="AlunoDetalhesModule.openRpgStatusCard()">
                            <span>📸 Card de Status</span>
                        </button>
                    ` : ''}
                    ${canGrantConquista ? `
                        <button type="button" class="btn btn-secondary btn-sm" onclick="AlunoDetalhesModule.openModalRpgFormularios(false)">
                            <span>⚙ Questionários RPG</span>
                        </button>
                    ` : ''}
                    <button type="button" class="btn btn-primary btn-sm" onclick="AlunoDetalhesModule.openModalDesempenho(${safeAlunoId}, '${encodedAlunoNome}')">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>
                        <span>Nova Avaliação RPG</span>
                    </button>
                </div>
            </div>
        `;

        let heroHtml = '';
        let focusCollapsibleHtml = '';
        if (atual && rpgUI) {
            const compareOptions = rpgHistory
                .filter(h => Number(h.id) !== Number(atual.id))
                .map(h => `<option value="${Number(h.id)}" ${Number(this.rpgCompareId) === Number(h.id) ? 'selected' : ''}>${UI.escapeHtml(UI.formatDate(h.data_avaliacao))} • Rank ${UI.escapeHtml(h.rank_combate)} (${Number(h.score_total)}/100)</option>`)
                .join('');

            const arquetipoObj = atual.arquetipo || rpgUI.computeArchetype(atual.pilares, atual.score_total);
            const atualCriteriaDef = Array.isArray(atual.criterios_definicao) && atual.criterios_definicao.length > 0
                ? atual.criterios_definicao
                : rpgUI.CRITERIA;
            const focoObj = atual.foco_evolucao || rpgUI.computeTrainingFocus(atual.criterios, atual.pilares, atualCriteriaDef);
            const badgesArr = (Array.isArray(atual.badges) && atual.badges.length > 0)
                ? atual.badges
                : rpgUI.computeBadges(atual.criterios, Boolean(atual.apto_sparring));

            heroHtml = `
                <div class="rpg-dashboard-grid">
                    <div class="rpg-radar-card">
                        <div style="width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;">
                            <span style="font-size: 11.5px; font-weight: 800; color: #38bdf8; text-transform: uppercase; letter-spacing: 0.05em;">Radar de Atributos</span>
                            <span style="font-size: 11px; color: #94a3b8;">${UI.escapeHtml(UI.formatDate(atual.data_avaliacao))}${atual.formulario_nome ? ` • ${UI.escapeHtml(atual.formulario_nome)}` : ''}</span>
                        </div>
                        ${rpgUI.renderRadarSvg(atual.pilares, anterior ? anterior.pilares : null, deltas)}
                        <div class="rpg-radar-legend">
                            <span class="rpg-legend-item"><span class="rpg-legend-swatch atual"></span>Atual (${Number(atual.score_total)} pts)</span>
                            ${anterior ? `<span class="rpg-legend-item"><span class="rpg-legend-swatch anterior"></span>${UI.escapeHtml(UI.formatDate(anterior.data_avaliacao))} (${Number(anterior.score_total)} pts)</span>` : ''}
                        </div>
                        ${rpgHistory.length > 1 ? `
                            <div class="rpg-compare-row">
                                <label for="rpg-compare-select" style="font-size: 11px; color: #94a3b8; font-weight: 600;">Comparar com:</label>
                                <select id="rpg-compare-select" class="select-filter" style="padding: 5px 8px; font-size: 11.5px;" onchange="AlunoDetalhesModule.onChangeRpgCompare(this.value)">
                                    <option value="">Sem sobreposição</option>
                                    ${compareOptions}
                                </select>
                            </div>
                        ` : ''}
                        <div style="display: flex; gap: 8px; width: 100%; flex-wrap: wrap;">
                            <button type="button" class="btn btn-secondary btn-sm rpg-story-trigger-btn" style="flex: 1;" onclick="AlunoDetalhesModule.openRpgStatusCard()">
                                <span>📸 Card de Status (Stories)</span>
                            </button>
                            ${canGrantConquista ? `
                                <button type="button" class="btn btn-secondary btn-sm" style="color: #38bdf8; border-color: rgba(56,189,248,0.4);" onclick="AlunoDetalhesModule.openEditAvaliacaoDesempenho(${Number(atual.id)})">
                                    <span>✏️ Editar Atual</span>
                                </button>
                            ` : ''}
                        </div>
                    </div>

                    <div class="rpg-stats-card">
                        <div class="rpg-summary-header">
                            ${rpgUI.renderRankBadgeHtml(atual.rank_combate, atual.rank_titulo, 'md')}
                            <div class="rpg-score-hero">
                                <strong>${Number(atual.score_total)}<span>/100</span></strong>
                                ${deltas ? rpgUI.renderDeltaBadgeHtml(deltas.score_total, ' pts') : ''}
                            </div>
                            ${rpgUI.renderSparringBadgeHtml(Boolean(atual.apto_sparring))}
                        </div>

                        <div style="margin-bottom: 12px;">
                            ${rpgUI.renderArchetypePillHtml(arquetipoObj)}
                        </div>

                        <div class="rpg-pillar-bars-list">
                            ${rpgUI.renderPillarBarsHtml(atual.pilares, deltas)}
                        </div>

                        ${atual.observacoes_instrutor ? `
                            <div class="rpg-instructor-note">
                                <strong style="color: #38bdf8; display: block; margin-bottom: 3px;">Feedback do Instrutor &amp; Metas Prajied:</strong>
                                ${UI.escapeHtml(atual.observacoes_instrutor)}
                            </div>
                        ` : ''}
                    </div>
                </div>
            `;

            focusCollapsibleHtml = `
                <details class="dossier-collapsible">
                    <summary class="dossier-collapsible-summary">
                        <span class="dossier-collapsible-title">Foco de Evolução, Badges &amp; Requisitos de Exame</span>
                        <span class="dossier-collapsible-right">
                            <span class="dossier-collapsible-pill">${badgesArr.length} badge(s)</span>
                            <span class="dossier-collapsible-chevron" aria-hidden="true">▾</span>
                        </span>
                    </summary>
                    <div class="dossier-collapsible-body">
                        ${rpgUI.renderFocusMissionCardHtml(focoObj)}
                        ${rpgUI.renderBadgesGridHtml(badgesArr)}
                        ${rpgUI.renderExamProgressionCardHtml(requisitosExame)}
                    </div>
                </details>
            `;
        } else {
            heroHtml = `
                <div class="stat-card" style="padding: 20px; text-align: center; margin-bottom: 14px; border: 1px dashed rgba(56, 189, 248, 0.3);">
                    <div style="font-size: 26px; margin-bottom: 6px;">🥋</div>
                    <h4 style="margin: 0 0 6px 0; color: #ffffff; font-size: 15px;">Ficha Técnica RPG de Combate</h4>
                    <p style="margin: 0; font-size: 12.5px; color: var(--text-muted);">
                        Este aluno ainda não possui uma avaliação RPG (5 atributos: Inteligência, Destreza, Agilidade, Força e Vitalidade). Clique em "Nova Avaliação RPG" acima para preencher.
                    </p>
                </div>
            `;
            if (rpgUI) {
                focusCollapsibleHtml = `
                    <details class="dossier-collapsible" open>
                        <summary class="dossier-collapsible-summary">
                            <span class="dossier-collapsible-title">Foco de Evolução, Badges &amp; Requisitos de Exame</span>
                            <span class="dossier-collapsible-right">
                                <span class="dossier-collapsible-pill">Pré-requisitos</span>
                                <span class="dossier-collapsible-chevron" aria-hidden="true">▾</span>
                            </span>
                        </summary>
                        <div class="dossier-collapsible-body">
                            ${rpgUI.renderExamProgressionCardHtml(requisitosExame)}
                        </div>
                    </details>
                `;
            }
        }

        const renderExpandedBlock = (d) => {
            if (Number(this.rpgExpandedEvalId) !== Number(d.id)) return '';
            if (!rpgUI || !(d.is_rpg || d.modelo_avaliacao === 'rpg')) return '';
            return `
                <div style="margin-top: 8px;">
                    ${rpgUI.renderCriteriaBreakdownHtml(d.criterios, Boolean(d.apto_sparring), d.criterios_definicao)}
                </div>
            `;
        };

        const conquistasProf = Array.isArray(data.conquistas_professor) ? data.conquistas_professor : [];
        const conquistasProfHtml = `
            <details class="dossier-collapsible">
                <summary class="dossier-collapsible-summary">
                    <span class="dossier-collapsible-title">Conquistas de Luta &amp; Honrarias (Professor)</span>
                    <span class="dossier-collapsible-right">
                        <span class="dossier-collapsible-pill">${conquistasProf.length} conquista(s)</span>
                        <span class="dossier-collapsible-chevron" aria-hidden="true">▾</span>
                    </span>
                </summary>
                <div class="dossier-collapsible-body">
                    <div class="conquistas-prof-section" style="margin: 0; border: none; padding: 0; background: transparent;">
                        <div class="conquistas-prof-head">
                            <div>
                                <p style="margin: 0;">Prêmios de cartel, sequências de vitórias e feitos concedidos manualmente ao atleta (exibidos no Painel do Aluno).</p>
                            </div>
                            ${canGrantConquista ? `
                                <button type="button" class="dossier-action-btn dossier-action-amber" onclick="AlunoDetalhesModule.openModalConquistaProfessor(${safeAlunoId})">
                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <path d="M5 12h14" />
                                        <path d="M12 5v14" />
                                    </svg>
                                    <span>Adicionar Conquista</span>
                                </button>
                            ` : ''}
                        </div>
                        ${conquistasProf.length === 0 ? `
                            <div class="conquistas-prof-empty">
                                Nenhuma conquista de luta ou honraria adicionada pelo professor ainda.
                            </div>
                        ` : `
                            <div class="conquistas-prof-grid">
                                ${conquistasProf.map((cp) => {
                                    const accent = UI.sanitizeColor(cp.cor_hex, '#f59e0b');
                                    const cId = Number(cp.id);
                                    return `
                                        <div class="conquista-prof-card" style="border-color: ${accent}55; background: ${accent}10;">
                                            <div class="conquista-prof-icon" style="background: ${accent}22; border-color: ${accent}55;">
                                                ${this.renderConquistaIconHtml(cp.icone, cp.titulo, 'conquista-prof-icon-img')}
                                            </div>
                                            <div class="conquista-prof-body">
                                                <div class="conquista-prof-top">
                                                    <strong>${UI.escapeHtml(cp.titulo)}</strong>
                                                    <span class="conquista-prof-cat" style="color: ${accent}; border-color: ${accent}44;">${UI.escapeHtml(cp.categoria || 'Lutas')}</span>
                                                </div>
                                                <p class="conquista-prof-desc">${UI.escapeHtml(cp.descricao)}</p>
                                                <div class="conquista-prof-meta">
                                                    <span>📅 ${UI.escapeHtml(UI.formatDate(cp.data_conquista))} • 👨‍🏫 ${UI.escapeHtml(cp.professor_nome || 'Não Informado')}</span>
                                                    ${canGrantConquista ? `
                                                        <div style="display: inline-flex; gap: 6px; align-items: center;">
                                                            <button type="button" class="btn btn-secondary btn-sm" style="padding: 2px 8px; font-size: 11px; color: #38bdf8; border-color: rgba(56,189,248,0.35);" onclick="AlunoDetalhesModule.openEditConquistaProfessor(${cId})">
                                                                ✏️ Editar
                                                            </button>
                                                            <button type="button" class="btn btn-secondary btn-sm" style="padding: 2px 8px; font-size: 11px; color: #fca5a5; border-color: rgba(239,68,68,0.35);" onclick="AlunoDetalhesModule.deleteConquistaProfessor(${cId})">
                                                                Remover
                                                            </button>
                                                        </div>
                                                    ` : ''}
                                                </div>
                                            </div>
                                        </div>
                                    `;
                                }).join('')}
                            </div>
                        `}
                    </div>
                </div>
            </details>
        `;

        const keepHistoryOpen = Boolean(this.rpgExpandedEvalId) || desList.length === 0;
        desTabEl.innerHTML = `
            ${rpgToolbarHtml}
            ${heroHtml}
            ${focusCollapsibleHtml}
            ${conquistasProfHtml}

            <details class="dossier-collapsible"${keepHistoryOpen ? ' open' : ''}>
                <summary class="dossier-collapsible-summary">
                    <span class="dossier-collapsible-title">Histórico de Avaliações Técnicas RPG</span>
                    <span class="dossier-collapsible-right">
                        <span class="dossier-collapsible-pill">${desList.length} avaliação(ões)</span>
                        <span class="dossier-collapsible-chevron" aria-hidden="true">▾</span>
                    </span>
                </summary>
                <div class="dossier-collapsible-body">
                    <div class="table-card">
                ${desList.length === 0 ? `
                    <div style="text-align: center; padding: 32px; color: var(--text-muted);">
                        Nenhuma avaliação registrada ainda para este atleta.
                    </div>
                ` : `
                    <div class="table-responsive dossier-desktop-table">
                        <table class="data-table">
                            <thead>
                                <tr>
                                    <th>Data</th>
                                    <th>Rank / Score</th>
                                    <th>Sparring</th>
                                    <th>5 Pilares RPG (0-20)</th>
                                    <th>Instrutor</th>
                                    <th style="text-align: right;">Ações</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${desList.map((d) => {
                                    const isRpg = d.is_rpg || d.modelo_avaliacao === 'rpg';
                                    const isExpanded = Number(this.rpgExpandedEvalId) === Number(d.id);
                                    if (!isRpg) {
                                        return `
                                            <tr>
                                                <td style="font-weight: 700;">${UI.formatDate(d.data_avaliacao)}</td>
                                                <td><span class="status-badge status-pending">Modelo Anterior</span></td>
                                                <td>—</td>
                                                <td style="font-size: 11.5px; color: #94a3b8;">
                                                    Clinch ${Number(d.nota_clinch ?? d.nota_clinch_sparring ?? 0).toFixed(1)} • Socos ${Number(d.nota_socos || 0).toFixed(1)} • Chutes ${Number(d.nota_chutes || 0).toFixed(1)} • Postura ${Number(d.nota_postura || 0).toFixed(1)}
                                                </td>
                                                <td><span style="font-size: 12px; color: #cbd5e1;">${UI.escapeHtml(d.professor_nome || 'Professor')}</span></td>
                                                <td style="text-align: right;">
                                                    <button type="button" class="btn btn-secondary btn-sm" style="color: #ef4444; border-color: rgba(239, 68, 68, 0.3); padding: 4px 10px; font-size: 11px;"
                                                        onclick="AlunoDetalhesModule.deleteAvaliacaoDesempenho(${Number(d.id)})">
                                                        Excluir
                                                    </button>
                                                </td>
                                            </tr>
                                        `;
                                    }
                                    const p = d.pilares || {};
                                    const critCount = Array.isArray(d.criterios_definicao) && d.criterios_definicao.length > 0 ? d.criterios_definicao.length : 20;
                                    return `
                                        <tr>
                                            <td style="font-weight: 700; white-space: nowrap;">
                                                <div>${UI.formatDate(d.data_avaliacao)}</div>
                                                ${d.formulario_nome ? `<div style="font-size: 11px; color: #7dd3fc; font-weight: 600; margin-top: 2px;">${UI.escapeHtml(d.formulario_nome)}</div>` : ''}
                                            </td>
                                            <td>
                                                <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                                                    ${rpgUI ? rpgUI.renderRankBadgeHtml(d.rank_combate, d.rank_titulo, 'sm') : `<strong>Rank ${UI.escapeHtml(d.rank_combate)}</strong>`}
                                                    <strong style="color: #ffffff; font-size: 13px;">${Number(d.score_total)}/100</strong>
                                                </div>
                                            </td>
                                            <td>${rpgUI ? rpgUI.renderSparringBadgeHtml(Boolean(d.apto_sparring)) : (d.apto_sparring ? 'Sim' : 'Não')}</td>
                                            <td style="font-size: 11.5px; color: #cbd5e1; white-space: nowrap;">
                                                <span style="color:#38bdf8;font-weight:700;">INT ${Number(p.inteligencia ?? d.score_inteligencia ?? 0)}</span> •
                                                <span style="color:#a855f7;font-weight:700;">DES ${Number(p.destreza ?? d.score_destreza ?? 0)}</span> •
                                                <span style="color:#22c55e;font-weight:700;">AGI ${Number(p.agilidade ?? d.score_agilidade ?? 0)}</span> •
                                                <span style="color:#f97316;font-weight:700;">FOR ${Number(p.forca ?? d.score_forca ?? 0)}</span> •
                                                <span style="color:#ef4444;font-weight:700;">VIT ${Number(p.vitalidade ?? d.score_vitalidade ?? 0)}</span>
                                            </td>
                                            <td><span style="font-size: 12px; color: #cbd5e1;">${UI.escapeHtml(d.professor_nome || 'Instrutor')}</span></td>
                                            <td style="text-align: right; white-space: nowrap;">
                                                <button type="button" class="btn btn-secondary btn-sm" style="padding: 4px 9px; font-size: 11px; margin-right: 4px;"
                                                    onclick="AlunoDetalhesModule.toggleRpgEvalDetails(${Number(d.id)})">
                                                    ${isExpanded ? `Ocultar ${critCount} itens` : `Ver ${critCount} itens`}
                                                </button>
                                                ${canGrantConquista ? `
                                                    <button type="button" class="btn btn-secondary btn-sm" style="color: #38bdf8; border-color: rgba(56, 189, 248, 0.35); padding: 4px 9px; font-size: 11px; margin-right: 4px;"
                                                        onclick="AlunoDetalhesModule.openEditAvaliacaoDesempenho(${Number(d.id)})">
                                                        ✏️ Editar
                                                    </button>
                                                ` : ''}
                                                <button type="button" class="btn btn-secondary btn-sm" style="color: #ef4444; border-color: rgba(239, 68, 68, 0.3); padding: 4px 9px; font-size: 11px;"
                                                    onclick="AlunoDetalhesModule.deleteAvaliacaoDesempenho(${Number(d.id)})">
                                                    Excluir
                                                </button>
                                            </td>
                                        </tr>
                                        ${isExpanded ? `
                                            <tr>
                                                <td colspan="6" style="background: rgba(15, 23, 42, 0.55); padding: 14px;">
                                                    ${d.observacoes_instrutor ? `<div style="font-size: 12px; color: #cbd5e1; margin-bottom: 10px;"><strong>Obs:</strong> ${UI.escapeHtml(d.observacoes_instrutor)}</div>` : ''}
                                                    ${renderExpandedBlock(d)}
                                                </td>
                                            </tr>
                                        ` : ''}
                                    `;
                                }).join('')}
                            </tbody>
                        </table>
                    </div>
                    <div class="dossier-mobile-list">
                        ${desList.map((d) => {
                            const isRpg = d.is_rpg || d.modelo_avaliacao === 'rpg';
                            const isExpanded = Number(this.rpgExpandedEvalId) === Number(d.id);
                            if (!isRpg) {
                                return `
                                    <div class="dossier-mobile-card">
                                        <div style="display:flex;justify-content:space-between;align-items:center;">
                                            <strong style="color:#fff;">${UI.formatDate(d.data_avaliacao)}</strong>
                                            <span style="font-size:11px;color:#94a3b8;">Modelo Anterior</span>
                                        </div>
                                        <button type="button" class="btn btn-secondary btn-sm" style="width:100%;color:#ef4444;border-color:rgba(239,68,68,0.3);"
                                            onclick="AlunoDetalhesModule.deleteAvaliacaoDesempenho(${Number(d.id)})">Excluir Avaliação</button>
                                    </div>
                                `;
                            }
                            const p = d.pilares || {};
                            const critCountMob = Array.isArray(d.criterios_definicao) && d.criterios_definicao.length > 0 ? d.criterios_definicao.length : 20;
                            return `
                                <div class="dossier-mobile-card">
                                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                                        <div>
                                            <strong style="color:#ffffff;font-size:13.5px;">${UI.formatDate(d.data_avaliacao)}</strong>
                                            ${d.formulario_nome ? `<div style="font-size:11px;color:#7dd3fc;">${UI.escapeHtml(d.formulario_nome)}</div>` : ''}
                                        </div>
                                        <strong style="color:#38bdf8;font-size:14px;">${Number(d.score_total)}/100</strong>
                                    </div>
                                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                                        ${rpgUI ? rpgUI.renderRankBadgeHtml(d.rank_combate, d.rank_titulo, 'sm') : ''}
                                        ${rpgUI ? rpgUI.renderSparringBadgeHtml(Boolean(d.apto_sparring)) : ''}
                                    </div>
                                    <div style="font-size:11.5px;color:#cbd5e1;display:flex;flex-wrap:wrap;gap:6px;">
                                        <span>INT ${Number(p.inteligencia ?? 0)}</span> •
                                        <span>DES ${Number(p.destreza ?? 0)}</span> •
                                        <span>AGI ${Number(p.agilidade ?? 0)}</span> •
                                        <span>FOR ${Number(p.forca ?? 0)}</span> •
                                        <span>VIT ${Number(p.vitalidade ?? 0)}</span>
                                    </div>
                                    ${d.observacoes_instrutor ? `<div style="font-size:12px;color:#94a3b8;">${UI.escapeHtml(d.observacoes_instrutor)}</div>` : ''}
                                    <div style="display:grid;grid-template-columns:repeat(${canGrantConquista ? 3 : 2},1fr);gap:8px;">
                                        <button type="button" class="btn btn-secondary btn-sm" style="min-height:38px;justify-content:center;"
                                            onclick="AlunoDetalhesModule.toggleRpgEvalDetails(${Number(d.id)})">
                                            ${isExpanded ? `Ocultar ${critCountMob}` : `Ver ${critCountMob}`}
                                        </button>
                                        ${canGrantConquista ? `
                                            <button type="button" class="btn btn-secondary btn-sm" style="min-height:38px;justify-content:center;color:#38bdf8;border-color:rgba(56,189,248,0.35);"
                                                onclick="AlunoDetalhesModule.openEditAvaliacaoDesempenho(${Number(d.id)})">
                                                ✏️ Editar
                                            </button>
                                        ` : ''}
                                        <button type="button" class="btn btn-secondary btn-sm" style="min-height:38px;justify-content:center;color:#ef4444;border-color:rgba(239,68,68,0.3);"
                                            onclick="AlunoDetalhesModule.deleteAvaliacaoDesempenho(${Number(d.id)})">
                                            Excluir
                                        </button>
                                    </div>
                                    ${renderExpandedBlock(d)}
                                </div>
                            `;
                        }).join('')}
                    </div>
                `}
                    </div>
                </div>
            </details>
        `;
    },

    // ==========================================
    // OPERAÇÕES CONTRATUAIS
    // ==========================================

    // 1. Trancar Matrícula
    openModalTrancarMatricula(matriculaId) {
        document.getElementById('trancar-matricula-id').value = matriculaId;
        document.getElementById('trancar-motivo-select').value = '';
        document.getElementById('trancar-motivo-custom').value = '';
        document.getElementById('trancar-motivo-custom-group').style.display = 'none';
        document.getElementById('trancar-data-retorno').value = '';
        document.getElementById('trancar-cancelar-faturas').checked = true;
        UI.openModal('modal-trancar-matricula');
    },

    async submitTrancarMatricula(e) {
        e.preventDefault();
        const matriculaId = document.getElementById('trancar-matricula-id').value;
        const selectMotivo = document.getElementById('trancar-motivo-select').value;
        const customMotivo = document.getElementById('trancar-motivo-custom').value.trim();
        const dataRetorno = document.getElementById('trancar-data-retorno').value;
        const cancelarFaturas = document.getElementById('trancar-cancelar-faturas').checked;

        const motivoFinal = selectMotivo === 'Outro' && customMotivo ? customMotivo : selectMotivo;
        if (!motivoFinal) {
            UI.showToast('Selecione ou informe o motivo do trancamento.', 'warning');
            return;
        }

        const btn = document.getElementById('btn-submit-trancar');
        btn.disabled = true;
        btn.innerHTML = `<div class="spinner"></div> Processando...`;

        try {
            const res = await API.post(`/planos/matriculas/${matriculaId}/trancar`, {
                motivo: motivoFinal,
                data_retorno_prevista: dataRetorno || null,
                cancelar_faturas_abertas: cancelarFaturas
            });

            UI.showToast(res.message, 'success');
            UI.closeModal('modal-trancar-matricula');
            await this.openDossier(this.currentAlunoId);
            if (window.AlunosModule) AlunosModule.loadAlunos();
            if (window.PlanosModule) PlanosModule.loadAll();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao trancar matrícula.', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Confirmar Trancamento';
        }
    },

    // 2. Destrancar Matrícula
    openModalDestrancar(matriculaId) {
        document.getElementById('destrancar-matricula-id').value = matriculaId;
        UI.openModal('modal-destrancar-matricula');
    },

    async submitDestrancarMatricula(e) {
        e.preventDefault();
        const matriculaId = document.getElementById('destrancar-matricula-id').value;
        const btn = document.getElementById('btn-submit-destrancar');
        btn.disabled = true;
        btn.innerHTML = `<div class="spinner"></div> Reativando...`;

        try {
            const res = await API.post(`/planos/matriculas/${matriculaId}/destrancar`, {});
            UI.showToast(res.message, 'success');
            UI.closeModal('modal-destrancar-matricula');
            await this.openDossier(this.currentAlunoId);
            if (window.AlunosModule) AlunosModule.loadAlunos();
            if (window.PlanosModule) PlanosModule.loadAll();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao destrancar matrícula.', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Confirmar Reativação';
        }
    },

    ensureTrocaPlanoPaymentControl() {
        const formBody = document.querySelector('#form-trocar-plano .modal-body');
        if (!formBody || document.getElementById('troca-forma-pagamento')) return;

        const wrapper = document.createElement('div');
        wrapper.style.marginBottom = '14px';
        wrapper.innerHTML = `
            <div class="form-group" style="margin-bottom: 8px;">
                <label for="troca-forma-pagamento">Forma de Pagamento Preferida</label>
                <select id="troca-forma-pagamento" class="form-select">
                    <option value="pix">PIX Instantâneo</option>
                    <option value="cartao_credito">Cartão de Crédito</option>
                    <option value="boleto">Boleto Bancário</option>
                    <option value="dinheiro">Dinheiro (Presencial)</option>
                    <option value="cartao_debito">Cartão de Débito (Presencial)</option>
                </select>
            </div>
            <label id="troca-debito-recorrente-wrap" style="display: none; align-items: center; gap: 8px; font-size: 12.5px; color: #38bdf8; cursor: pointer;">
                <input type="checkbox" id="troca-debito-recorrente">
                <span>Ativar Débito Recorrente (cobrança mensal automática no cartão)</span>
            </label>
        `;
        formBody.appendChild(wrapper);

        const sel = document.getElementById('troca-forma-pagamento');
        const wrapRec = document.getElementById('troca-debito-recorrente-wrap');
        if (sel && wrapRec) {
            sel.addEventListener('change', () => {
                wrapRec.style.display = sel.value === 'cartao_credito' ? 'flex' : 'none';
            });
        }
    },

    // 3. Trocar Plano (Upgrade / Downgrade)
    openModalTrocarPlano(matriculaId, planoAtualId, planoAtualNome, valorAtual) {
        this.ensureTrocaPlanoPaymentControl();
        document.getElementById('troca-matricula-id').value = matriculaId;
        document.getElementById('troca-plano-atual-nome').textContent = planoAtualNome;
        document.getElementById('troca-plano-atual-valor').textContent = `${UI.formatCurrency(valorAtual)} / mês`;
        document.getElementById('troca-plano-atual-valor').dataset.valor = valorAtual;

        const selectNovo = document.getElementById('troca-novo-plano-id');
        selectNovo.innerHTML = '<option value="">Selecione o novo plano...</option>' + 
            this.planosCache
                .filter(p => p.id != planoAtualId && p.ativo == 1)
                .map(p => `<option value="${Number(p.id)}" data-valor="${Number(p.valor_mensal) || 0}">${UI.escapeHtml(p.nome)} - ${UI.formatCurrency(p.valor_mensal)}/mês</option>`)
                .join('');

        document.getElementById('troca-novo-valor').value = '';
        const diaPadrao = (this.currentMatricula && this.currentMatricula.dia_vencimento)
            ? Number(this.currentMatricula.dia_vencimento)
            : UI.getCurrentDayOfMonth();
        UI.populateDueDaySelect(document.getElementById('troca-novo-vencimento'), diaPadrao);
        const trocaFormaEl = document.getElementById('troca-forma-pagamento');
        const trocaRecWrap = document.getElementById('troca-debito-recorrente-wrap');
        const trocaRecChk = document.getElementById('troca-debito-recorrente');
        if (trocaFormaEl) {
            trocaFormaEl.value = this.currentMatricula?.forma_pagamento_preferida || 'pix';
            if (trocaRecWrap) trocaRecWrap.style.display = trocaFormaEl.value === 'cartao_credito' ? 'flex' : 'none';
        }
        if (trocaRecChk) {
            trocaRecChk.checked = Number(this.currentMatricula?.debito_recorrente) === 1;
        }
        document.getElementById('troca-motivo').value = '';
        document.getElementById('troca-badge-tipo').style.display = 'none';

        UI.openModal('modal-trocar-plano');
    },

    updateTrocaPlanoPreview(novoPlanoId) {
        const badge = document.getElementById('troca-badge-tipo');
        const inputValor = document.getElementById('troca-novo-valor');
        if (!novoPlanoId) {
            badge.style.display = 'none';
            inputValor.value = '';
            return;
        }

        const planoNovo = this.planosCache.find(p => p.id == novoPlanoId);
        if (!planoNovo) return;

        inputValor.value = parseFloat(planoNovo.valor_mensal).toFixed(2);

        const valorAtual = parseFloat(document.getElementById('troca-plano-atual-valor').dataset.valor || 0);
        const isUpgrade = parseFloat(planoNovo.valor_mensal) > valorAtual;

        badge.style.display = 'inline-block';
        if (isUpgrade) {
            badge.textContent = '🚀 UPGRADE';
            badge.style.background = 'rgba(16, 185, 129, 0.2)';
            badge.style.color = '#10b981';
            badge.style.border = '1px solid rgba(16, 185, 129, 0.4)';
        } else {
            badge.textContent = '🔻 DOWNGRADE';
            badge.style.background = 'rgba(56, 189, 248, 0.2)';
            badge.style.color = '#38bdf8';
            badge.style.border = '1px solid rgba(56, 189, 248, 0.4)';
        }
    },

    async submitTrocarPlano(e) {
        e.preventDefault();
        const matriculaId = document.getElementById('troca-matricula-id').value;
        const novo_plano_id = document.getElementById('troca-novo-plano-id').value;
        const novo_valor_acordado = parseFloat(document.getElementById('troca-novo-valor').value);
        const novo_dia_vencimento = parseInt(document.getElementById('troca-novo-vencimento').value, 10);
        const forma_pagamento = document.getElementById('troca-forma-pagamento')?.value || null;
        const debito_recorrente = forma_pagamento === 'cartao_credito' && Boolean(document.getElementById('troca-debito-recorrente')?.checked);
        const motivo = document.getElementById('troca-motivo').value.trim();

        if (!novo_plano_id || isNaN(novo_valor_acordado) || novo_valor_acordado <= 0) {
            UI.showToast('Selecione o novo plano e informe um valor mensal válido.', 'warning');
            return;
        }

        if (!Number.isInteger(novo_dia_vencimento) || novo_dia_vencimento < 1 || novo_dia_vencimento > 31) {
            UI.showToast('Selecione um dia de vencimento válido entre 1 e 31.', 'warning');
            return;
        }

        const btn = document.getElementById('btn-submit-troca-plano');
        btn.disabled = true;
        btn.innerHTML = `<div class="spinner"></div> Processando migração...`;

        try {
            const res = await API.post(`/planos/matriculas/${matriculaId}/trocar-plano`, {
                novo_plano_id,
                novo_valor_acordado,
                novo_dia_vencimento,
                ...(forma_pagamento ? { forma_pagamento, debito_recorrente } : {}),
                motivo
            });

            UI.showToast(res.message, 'success');
            UI.closeModal('modal-trocar-plano');
            await this.openDossier(this.currentAlunoId);
            if (window.AlunosModule) AlunosModule.loadAlunos();
            if (window.PlanosModule) PlanosModule.loadAll();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao trocar plano.', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Confirmar Migração';
        }
    },

    // 4. Cancelar Matrícula
    openModalCancelarMatricula(matriculaId) {
        document.getElementById('cancelar-matricula-id').value = matriculaId;
        document.getElementById('cancelar-motivo-select').value = '';
        document.getElementById('cancelar-motivo-obs').value = '';
        document.getElementById('cancelar-faturas-pendentes').checked = true;
        UI.openModal('modal-cancelar-matricula');
    },

    async submitCancelarMatricula(e) {
        e.preventDefault();
        const matriculaId = document.getElementById('cancelar-matricula-id').value;
        const motivoSelect = document.getElementById('cancelar-motivo-select').value;
        const obs = document.getElementById('cancelar-motivo-obs').value.trim();
        const cancelarFaturas = document.getElementById('cancelar-faturas-pendentes').checked;

        if (!motivoSelect) {
            UI.showToast('Selecione a justificativa do cancelamento.', 'warning');
            return;
        }

        const motivoFinal = obs ? `${motivoSelect} (${obs})` : motivoSelect;

        const btn = document.getElementById('btn-submit-cancelar');
        btn.disabled = true;
        btn.innerHTML = `<div class="spinner"></div> Cancelando...`;

        try {
            const res = await API.post(`/planos/matriculas/${matriculaId}/cancelar`, {
                motivo: motivoFinal,
                cancelar_faturas_abertas: cancelarFaturas
            });

            UI.showToast(res.message, 'success');
            UI.closeModal('modal-cancelar-matricula');
            await this.openDossier(this.currentAlunoId);
            if (window.AlunosModule) AlunosModule.loadAlunos();
            if (window.PlanosModule) PlanosModule.loadAll();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao cancelar contrato.', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Confirmar Cancelamento';
        }
    },

    ensureNovaMatriculaPaymentControls() {
        const formBody = document.querySelector('#form-nova-matricula-aluno .modal-body');
        if (!formBody || document.getElementById('nova-mat-forma-pagamento')) return;

        const wrapper = document.createElement('div');
        wrapper.style.marginBottom = '14px';
        wrapper.innerHTML = `
            <div class="form-group" style="margin-bottom: 10px;">
                <label for="nova-mat-forma-pagamento">Forma de Pagamento <span class="required">*</span></label>
                <select id="nova-mat-forma-pagamento" class="form-select">
                    <option value="pix">PIX Instantâneo</option>
                    <option value="cartao_credito">Cartão de Crédito (Link / Checkout)</option>
                    <option value="boleto">Boleto Bancário</option>
                    <option value="dinheiro">Dinheiro (Presencial)</option>
                    <option value="cartao_debito">Cartão de Débito (Presencial)</option>
                </select>
            </div>
            <div id="nova-mat-link-cartao-wrap" style="display: none; flex-direction: column; gap: 6px;">
                <label style="display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: #34d399; cursor: pointer;">
                    <input type="checkbox" id="nova-mat-debito-recorrente" checked>
                    <span>Ativar Débito Recorrente (cobrança mensal automática no cartão)</span>
                </label>
                <label style="display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: #38bdf8; cursor: pointer;">
                    <input type="checkbox" id="nova-mat-gerar-link-cartao" checked>
                    <span>Abrir / enviar link de pagamento no cartão após efetivar</span>
                </label>
            </div>
        `;
        formBody.appendChild(wrapper);

        const sel = document.getElementById('nova-mat-forma-pagamento');
        const wrap = document.getElementById('nova-mat-link-cartao-wrap');
        if (sel && wrap) {
            sel.addEventListener('change', () => {
                wrap.style.display = sel.value === 'cartao_credito' ? 'flex' : 'none';
            });
        }
    },

    // 5. Nova Matrícula para Aluno no Dossiê
    openModalNovaMatricula(alunoId) {
        this.ensureNovaMatriculaPaymentControls();
        document.getElementById('nova-mat-aluno-id').value = alunoId;
        const select = document.getElementById('nova-mat-plano-id');
        select.innerHTML = '<option value="">Selecione um plano comercial...</option>' + 
            this.planosCache.filter(p => p.ativo == 1).map(p => `
                <option value="${Number(p.id)}">${UI.escapeHtml(p.nome)} - ${UI.formatCurrency(p.valor_mensal)}/mês</option>
            `).join('');

        document.getElementById('nova-mat-valor').value = '';
        UI.populateDueDaySelect(document.getElementById('nova-mat-vencimento'), UI.getCurrentDayOfMonth());
        document.getElementById('nova-mat-desconto').value = '';
        const selForma = document.getElementById('nova-mat-forma-pagamento');
        const linkWrap = document.getElementById('nova-mat-link-cartao-wrap');
        const chkRec = document.getElementById('nova-mat-debito-recorrente');
        const chkLink = document.getElementById('nova-mat-gerar-link-cartao');
        if (selForma) selForma.value = 'pix';
        if (linkWrap) linkWrap.style.display = 'none';
        if (chkRec) chkRec.checked = true;
        if (chkLink) chkLink.checked = true;
        UI.openModal('modal-nova-matricula-aluno');
    },

    async submitNovaMatricula(e) {
        e.preventDefault();
        const aluno_id = document.getElementById('nova-mat-aluno-id').value;
        const plano_id = document.getElementById('nova-mat-plano-id').value;
        const valor_acordado = parseFloat(document.getElementById('nova-mat-valor').value);
        const dia_vencimento = parseInt(document.getElementById('nova-mat-vencimento').value, 10);
        const desconto_motivo = document.getElementById('nova-mat-desconto').value.trim();
        const forma_pagamento = document.getElementById('nova-mat-forma-pagamento')?.value || 'pix';
        const debito_recorrente = forma_pagamento === 'cartao_credito' && Boolean(document.getElementById('nova-mat-debito-recorrente')?.checked);
        const abrirLinkCartao = Boolean(document.getElementById('nova-mat-gerar-link-cartao')?.checked);

        if (!plano_id || isNaN(valor_acordado) || valor_acordado <= 0) {
            UI.showToast('Selecione o plano e confirme o valor mensal.', 'warning');
            return;
        }

        if (!Number.isInteger(dia_vencimento) || dia_vencimento < 1 || dia_vencimento > 31) {
            UI.showToast('Selecione um dia de vencimento válido entre 1 e 31.', 'warning');
            return;
        }

        const btn = document.getElementById('btn-submit-nova-mat');
        btn.disabled = true;
        btn.innerHTML = `<div class="spinner"></div> Processando matrícula...`;

        try {
            const res = await API.post('/planos/matriculas', {
                aluno_id,
                plano_id,
                valor_acordado,
                dia_vencimento,
                desconto_motivo,
                forma_pagamento,
                debito_recorrente
            });

            UI.showToast(res.message, 'success');
            UI.closeModal('modal-nova-matricula-aluno');
            await this.openDossier(this.currentAlunoId);
            if (window.AlunosModule) AlunosModule.loadAlunos();
            if (window.PlanosModule) PlanosModule.loadAll();
            if (forma_pagamento === 'cartao_credito' && abrirLinkCartao && res.fatura_id && window.PlanosModule) {
                PlanosModule.abrirModalLinkCartao(res.fatura_id, { debitoRecorrente: debito_recorrente });
            }
        } catch (err) {
            UI.showToast(err.message || 'Erro ao efetivar matrícula.', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Efetivar Matrícula';
        }
    },

    // 6. Baixa de Fatura no Dossiê
    async darBaixaFatura(faturaId) {
        if (!this.currentData || !this.currentData.faturas) return;
        const fat = this.currentData.faturas.find(f => f.id == faturaId);
        if (fat && window.PlanosModule) {
            PlanosModule.openModalBaixa(
                Number(fat.id),
                Number(fat.valor_original) || 0,
                this.currentData.aluno.nome_completo || 'Aluno',
                fat.competencia || '',
                { debitoRecorrente: Boolean(this.currentMatricula?.debito_recorrente) }
            );
            return;
        }

        if (!confirm('Deseja confirmar o pagamento manual desta mensalidade?')) return;
        try {
            await API.patch(`/faturas/${faturaId}/pagar`, { metodo_pagamento: 'dinheiro' });
            UI.showToast('Mensalidade baixada com sucesso!', 'success');
            if (this.currentAlunoId) {
                await this.openDossier(this.currentAlunoId);
            }
            if (window.PlanosModule) PlanosModule.loadFaturas();
        } catch (err) {
            UI.showToast('Erro ao baixar fatura: ' + err.message, 'error');
        }
    },

    // 7. Modal e Lançamento de Avaliações Técnicas de Graduação
    openModalAvaliacao(alunoId, modalidadeId, graduacaoNivelId) {
        if (!this.currentData || !this.currentData.avaliacoes) return;
        const av = this.currentData.avaliacoes.find(a => a.modalidade_id == modalidadeId && a.graduacao_nivel_id == graduacaoNivelId);
        if (!av) {
            UI.showToast('Graduação não localizada no dossiê do aluno.', 'error');
            return;
        }

        this.currentAvaliacao = JSON.parse(JSON.stringify(av));

        document.getElementById('avaliacao-aluno-id').value = alunoId;
        document.getElementById('avaliacao-modalidade-id').value = modalidadeId;
        document.getElementById('avaliacao-graduacao-nivel-id').value = graduacaoNivelId;

        document.getElementById('avaliacao-modal-subtitle').textContent = 
            `${this.currentData.aluno.nome_completo} • ${av.modalidade_nome}`;

        document.getElementById('avaliacao-belt-preview').innerHTML = 
            UI.renderBeltBadge(av.nivel_nome, av.cor_hex_primaria, av.cor_hex_secundaria);

        document.getElementById('avaliacao-faixa-nome').textContent = av.nivel_nome;
        document.getElementById('avaliacao-exigencia-minima').innerHTML = 
            `Exigência mínima: <strong style="color: #38bdf8;">${Number(av.porcentagem_minima || 70)}%</strong>`;

        document.getElementById('avaliacao-observacoes').value = av.observacoes_professor || '';

        this.renderAvaliacaoItens();
        this.recalculateLiveScore();

        UI.openModal('modal-avaliacao-graduacao');
    },

    renderAvaliacaoItens() {
        const container = document.getElementById('avaliacao-itens-container');
        if (!container || !this.currentAvaliacao) return;

        const itens = this.currentAvaliacao.itens_avaliados || [];
        if (itens.length === 0) {
            container.innerHTML = `<div style="text-align: center; color: var(--text-muted); padding: 20px;">Nenhum requisito cadastrado nesta faixa. Configure em "Graduações & Faixas".</div>`;
            return;
        }

        container.innerHTML = itens.map((item, idx) => {
            const currentNota = Number(item.nota) || 0;
            return `
                <div style="background: rgba(15, 23, 42, 0.5); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 12px 14px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
                    <div style="flex: 1; min-width: 200px;">
                        <span style="font-weight: 600; font-size: 13px; color: var(--text-main); display: block;">
                            ${idx + 1}. ${UI.escapeHtml(item.item)}
                        </span>
                    </div>

                    <!-- 5 Notas Aplicáveis (1 a 5) -->
                    <div style="display: flex; align-items: center; gap: 6px;">
                        ${[1, 2, 3, 4, 5].map(nota => {
                            const isSelected = currentNota === nota;
                            return `
                                <button type="button" 
                                    class="btn ${isSelected ? 'btn-primary' : 'btn-secondary'}"
                                    style="width: 38px; height: 36px; padding: 0; font-size: 13px; font-weight: 700; ${isSelected ? 'box-shadow: 0 0 10px rgba(56, 189, 248, 0.5); border-color: #38bdf8;' : ''}"
                                    onclick="AlunoDetalhesModule.setNotaItem(${idx}, ${nota})">
                                    ${nota}
                                </button>
                            `;
                        }).join('')}
                    </div>
                </div>
            `;
        }).join('');
    },

    setNotaItem(idx, nota) {
        if (!this.currentAvaliacao || !this.currentAvaliacao.itens_avaliados[idx]) return;
        this.currentAvaliacao.itens_avaliados[idx].nota = nota;
        this.renderAvaliacaoItens();
        this.recalculateLiveScore();
    },

    recalculateLiveScore() {
        if (!this.currentAvaliacao) return;
        const itens = this.currentAvaliacao.itens_avaliados || [];
        const totalPossivel = itens.length * 5;
        let totalObtido = 0;
        itens.forEach(i => { totalObtido += (Number(i.nota) || 0); });

        const pct = totalPossivel > 0 ? parseFloat(((totalObtido / totalPossivel) * 100).toFixed(2)) : 0;
        const minPct = Number(this.currentAvaliacao.porcentagem_minima) || 70.00;
        const isApto = pct >= minPct;

        const livePctEl = document.getElementById('avaliacao-live-pct');
        const livePtsEl = document.getElementById('avaliacao-live-pts');
        const statusBadgeEl = document.getElementById('avaliacao-live-status-badge');
        const promoBox = document.getElementById('avaliacao-promocao-box');
        const proxFaixaTexto = document.getElementById('avaliacao-proxima-faixa-texto');

        if (livePctEl) livePctEl.textContent = `${pct}%`;
        if (livePtsEl) livePtsEl.textContent = `(${totalObtido} / ${totalPossivel} pts)`;

        if (statusBadgeEl) {
            statusBadgeEl.innerHTML = isApto
                ? `<span class="badge-status ativo" style="font-size: 11px; font-weight: 700;">✅ Apto para Próxima Fase</span>`
                : `<span class="badge-status pendente" style="font-size: 11px;">⏳ Abaixo do Mínimo (${minPct}%)</span>`;
        }

        if (promoBox) {
            if (isApto) {
                promoBox.style.display = 'block';
                if (proxFaixaTexto) {
                    if (this.currentAvaliacao.proxima_graduacao) {
                        proxFaixaTexto.innerHTML = `Próxima graduação: <strong style="color: #ffffff;">${UI.escapeHtml(this.currentAvaliacao.proxima_graduacao.nome)}</strong>`;
                    } else {
                        proxFaixaTexto.innerHTML = `<span style="color: #10b981;">Nível máximo desta modalidade atingido!</span>`;
                    }
                }
            } else {
                promoBox.style.display = 'none';
            }
        }
    },

    async submitAvaliacao(e) {
        e.preventDefault();
        if (!this.currentAvaliacao) return;

        const alunoId = document.getElementById('avaliacao-aluno-id').value;
        const modalidadeId = document.getElementById('avaliacao-modalidade-id').value;
        const graduacaoNivelId = document.getElementById('avaliacao-graduacao-nivel-id').value;
        const observacoes = document.getElementById('avaliacao-observacoes').value;

        const btn = document.getElementById('btn-salvar-avaliacao');
        btn.disabled = true;
        btn.innerHTML = `<div class="spinner"></div> Salvando...`;

        try {
            const res = await API.post(`/alunos/${alunoId}/avaliacoes-graduacao`, {
                modalidade_id: modalidadeId,
                graduacao_nivel_id: graduacaoNivelId,
                itens_avaliados: this.currentAvaliacao.itens_avaliados,
                observacoes
            });

            UI.showToast(res.message, 'success');
            await this.openDossier(alunoId);
            this.switchTab('graduacoes');
            UI.closeModal('modal-avaliacao-graduacao');
            if (window.AlunosModule) AlunosModule.loadAlunos();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao salvar avaliação.', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = '💾 Salvar Avaliação';
        }
    },

    async aprovarPromocao() {
        if (!this.currentAvaliacao) return;
        const alunoId = document.getElementById('avaliacao-aluno-id').value;
        const modalidadeId = document.getElementById('avaliacao-modalidade-id').value;
        const graduacaoNivelId = document.getElementById('avaliacao-graduacao-nivel-id').value;
        const observacoes = document.getElementById('avaliacao-observacoes').value;

        const proxNome = this.currentAvaliacao.proxima_graduacao 
            ? this.currentAvaliacao.proxima_graduacao.nome 
            : 'próxima faixa';

        if (!confirm(`Deseja confirmar a promoção oficial deste aluno para "${proxNome}"?`)) return;

        const btn = document.getElementById('btn-aprovar-promocao');
        btn.disabled = true;
        btn.innerHTML = `<div class="spinner"></div> Promovendo...`;

        try {
            const res = await API.post(`/alunos/${alunoId}/aprovar-promocao`, {
                modalidade_id: modalidadeId,
                graduacao_nivel_id: graduacaoNivelId,
                observacoes
            });

            UI.showToast(res.message, 'success');
            UI.closeModal('modal-avaliacao-graduacao');
            await this.openDossier(alunoId);
            this.switchTab('graduacoes');
            if (window.AlunosModule) AlunosModule.loadAlunos();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao aprovar promoção.', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = '🎓 Aprovar Graduação & Promover';
            }
        }
    },

    async retrocederGraduacao(alunoId, modalidadeId, graduacaoId = null) {
        const av = this.currentData?.avaliacoes?.find(
            a => Number(a.modalidade_id) === Number(modalidadeId) && (!graduacaoId || Number(a.aluno_graduacao_id) === Number(graduacaoId))
        );
        const grad = this.currentData?.graduacoes?.find(
            g => Number(g.modalidade_id) === Number(modalidadeId) && Number(g.atual) === 1
        );

        const faixaAtualNome = av?.nivel_nome || grad?.nivel_nome || 'faixa atual';
        const faixaDestinoNome = av?.graduacao_anterior_retrocesso?.nome
            || grad?.graduacao_anterior_retrocesso?.nome
            || 'faixa anterior';

        if (!confirm(`Deseja retroceder a graduação de "${faixaAtualNome}" de volta para "${faixaDestinoNome}"? A avaliação salva anteriormente será preservada.`)) {
            return;
        }

        try {
            const payload = { modalidade_id: Number(modalidadeId) };
            if (graduacaoId && Number(graduacaoId) > 0) {
                payload.graduacao_id = Number(graduacaoId);
            }

            const res = await API.post(`/alunos/${Number(alunoId)}/retroceder-graduacao`, payload);
            UI.showToast(res.message || 'Graduação retrocedida com sucesso!', 'success');
            await this.openDossier(alunoId);
            this.switchTab('graduacoes');
            if (window.AlunosModule) AlunosModule.loadAlunos();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao retroceder graduação.', 'error');
        }
    },

    // 8. Modal e Registro da Avaliação Técnica Gamificada (RPG Multi-Modalidade)
    async loadRpgFormularios(force = false) {
        if (!force && Array.isArray(this.rpgFormularios) && this.rpgFormularios.length > 0) {
            return this.rpgFormularios;
        }
        try {
            const res = await API.get('/rpg-formularios');
            if (res && res.success && Array.isArray(res.data) && res.data.length > 0) {
                this.rpgFormularios = res.data;
                return this.rpgFormularios;
            }
        } catch {
            // Fallback seguro para template embutido em RpgAvaliacaoUI
        }
        const rpgUI = window.RpgAvaliacaoUI;
        this.rpgFormularios = rpgUI ? [{
            id: null,
            nome: 'Muay Thai — Oficial (Padrão)',
            descricao: 'Questionário técnico oficial de 20 critérios.',
            modalidade_id: null,
            modalidade_nome: 'Muay Thai',
            is_padrao: true,
            total_criterios: rpgUI.CRITERIA.length,
            criterios: rpgUI.CRITERIA
        }] : [];
        return this.rpgFormularios;
    },

    async loadModalidadesForRpg() {
        if (Array.isArray(this.modalidadesCache) && this.modalidadesCache.length > 0) {
            return this.modalidadesCache;
        }
        try {
            const res = await API.get('/modalidades');
            if (res && res.success && Array.isArray(res.data)) {
                this.modalidadesCache = res.data;
            }
        } catch {
            // silencioso
        }
        return this.modalidadesCache || [];
    },

    getSelectedRpgFormulario() {
        if (this.rpgSelectedFormularioId === '__snapshot__' && this.rpgEditingSnapshotForm) {
            return this.rpgEditingSnapshotForm;
        }
        if (!Array.isArray(this.rpgFormularios) || this.rpgFormularios.length === 0) return null;
        if (this.rpgSelectedFormularioId !== null && this.rpgSelectedFormularioId !== undefined && this.rpgSelectedFormularioId !== '') {
            const found = this.rpgFormularios.find(f => String(f.id) === String(this.rpgSelectedFormularioId));
            if (found) return found;
        }
        return this.rpgFormularios.find(f => f.is_padrao) || this.rpgFormularios[0] || null;
    },

    getActiveRpgCriteria() {
        const selected = this.getSelectedRpgFormulario();
        if (selected && Array.isArray(selected.criterios) && selected.criterios.length > 0) {
            return selected.criterios;
        }
        return window.RpgAvaliacaoUI ? window.RpgAvaliacaoUI.CRITERIA : [];
    },

    populateRpgFormularioSelect() {
        const sel = document.getElementById('desempenho-formulario-id');
        if (!sel) return;
        const forms = this.rpgFormularios || [];
        const opts = [];

        if (this.rpgEditingSnapshotForm) {
            const snap = this.rpgEditingSnapshotForm;
            const snapQtd = Array.isArray(snap.criterios) ? snap.criterios.length : 0;
            const snapSelected = this.rpgSelectedFormularioId === '__snapshot__' ? 'selected' : '';
            opts.push(`<option value="__snapshot__" ${snapSelected}>${UI.escapeHtml(snap.nome)} [Modelo original desta avaliação] (${snapQtd} critérios)</option>`);
        }

        if (forms.length === 0 && opts.length === 0) {
            sel.innerHTML = '<option value="">Muay Thai — Oficial (Padrão)</option>';
            return;
        }

        forms.forEach((f) => {
            const modTxt = f.modalidade_nome ? ` [${f.modalidade_nome}]` : ' [Todas]';
            const qtd = Array.isArray(f.criterios) ? f.criterios.length : (f.total_criterios || 0);
            const selected = String(f.id) === String(this.rpgSelectedFormularioId) ? 'selected' : '';
            opts.push(`<option value="${f.id !== null && f.id !== undefined ? Number(f.id) : ''}" ${selected}>${UI.escapeHtml(f.nome)}${UI.escapeHtml(modTxt)} (${qtd} critérios)</option>`);
        });
        sel.innerHTML = opts.join('');
    },

    syncRpgModalHeaderInfo() {
        const form = this.getSelectedRpgFormulario();
        const activeCriteria = this.getActiveRpgCriteria();
        const maxScale = window.RpgAvaliacaoUI?.CRITERIA_MAX || 10;
        const isEditing = Boolean(this.rpgEditingEvalId);
        const prefix = isEditing ? 'Editar Avaliação RPG' : 'Avaliação Técnica RPG';
        const tituloEl = document.getElementById('desempenho-modal-titulo');
        if (tituloEl) {
            tituloEl.textContent = form ? `${prefix} — ${form.nome}` : prefix;
        }
        const sub = document.getElementById('desempenho-modal-sub');
        if (sub) {
            const atletaNome = this._rpgCurrentAlunoNome || 'Atleta';
            const modLabel = form && form.modalidade_nome ? `${form.modalidade_nome} • ` : '';
            sub.textContent = `Atleta: ${atletaNome} • ${modLabel}${activeCriteria.length} critérios (0 a ${maxScale})`;
        }
    },

    async openModalDesempenho(alunoId, alunoNome) {
        this.rpgEditingEvalId = null;
        this.rpgEditingSnapshotForm = null;
        const editIdInput = document.getElementById('desempenho-edit-id');
        if (editIdInput) editIdInput.value = '';
        document.getElementById('desempenho-aluno-id').value = alunoId;
        this._rpgCurrentAlunoNome = alunoNome ? decodeURIComponent(alunoNome) : 'Atleta';

        const dataInput = document.getElementById('desempenho-data');
        if (dataInput) {
            dataInput.value = new Date().toISOString().split('T')[0];
        }

        const forms = await this.loadRpgFormularios(true);
        // Auto-seleciona questionário compatível com a graduação/modalidade atual do aluno, ou padrão
        let defaultForm = null;
        const grads = Array.isArray(this.currentData?.graduacoes) ? this.currentData.graduacoes : [];
        const gradAtual = grads.find(g => g.atual === 1 || g.atual === true) || grads[0] || null;
        if (gradAtual && gradAtual.modalidade_id) {
            defaultForm = forms.find(f => Number(f.modalidade_id) === Number(gradAtual.modalidade_id)) || null;
        }
        if (!defaultForm) {
            defaultForm = forms.find(f => f.is_padrao) || forms[0] || null;
        }
        this.rpgSelectedFormularioId = defaultForm && defaultForm.id !== undefined ? defaultForm.id : null;
        this.populateRpgFormularioSelect();
        this.syncRpgModalHeaderInfo();

        const btnGerenciarModal = document.getElementById('btn-gerenciar-rpg-formularios-modal');
        if (btnGerenciarModal) {
            const canManage = !window.AuthModule || AuthModule.can('manage_conquistas') || AuthModule.can('promote_faixas');
            btnGerenciarModal.style.display = canManage ? 'inline-flex' : 'none';
        }

        const activeCriteria = this.getActiveRpgCriteria();
        const criteriosIniciais = {};
        activeCriteria.forEach(c => { criteriosIniciais[c.id] = 0; });
        this.rpgFormState = {
            apto_sparring: null,
            criterios: criteriosIniciais
        };

        const obsInput = document.getElementById('desempenho-obs');
        if (obsInput) obsInput.value = '';

        const btnCarregarUltima = document.getElementById('btn-rpg-carregar-ultima');
        const hasPriorRpg = Boolean(this.currentData?.avaliacao_rpg?.historico?.length > 0);
        if (btnCarregarUltima) {
            btnCarregarUltima.style.display = hasPriorRpg ? 'inline-flex' : 'none';
        }

        const btnSubmit = document.getElementById('btn-salvar-desempenho');
        if (btnSubmit) {
            btnSubmit.disabled = false;
            btnSubmit.innerHTML = '💾 Salvar Avaliação RPG';
        }

        this.syncRpgSparringButtonsUi();
        this.renderRpgFormCriteria();
        this.updateRpgLiveScoreboard();

        UI.openModal('modal-avaliacao-desempenho');
    },

    async openEditAvaliacaoDesempenho(evalId) {
        const numEvalId = Number(evalId);
        const list = (this.currentData?.avaliacoes_desempenho || []).concat(this.currentData?.avaliacao_rpg?.historico || []);
        const target = list.find(item => Number(item.id) === numEvalId);
        if (!target || !(target.is_rpg || target.modelo_avaliacao === 'rpg')) {
            UI.showToast('Avaliação RPG não encontrada para edição.', 'error');
            return;
        }

        const aluno = this.currentData?.aluno || {};
        const alunoId = Number(target.aluno_id || aluno.id || this.currentAlunoId);
        this.rpgEditingEvalId = numEvalId;
        this.rpgEditingSnapshotForm = null;
        this._rpgCurrentAlunoNome = aluno.nome_completo || 'Atleta';

        const editIdInput = document.getElementById('desempenho-edit-id');
        if (editIdInput) editIdInput.value = String(numEvalId);
        document.getElementById('desempenho-aluno-id').value = String(alunoId);

        const dataInput = document.getElementById('desempenho-data');
        if (dataInput) {
            const rawDate = target.data_avaliacao ? String(target.data_avaliacao) : '';
            dataInput.value = /^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : new Date().toISOString().split('T')[0];
        }

        const obsInput = document.getElementById('desempenho-obs');
        if (obsInput) {
            obsInput.value = target.observacoes_instrutor || target.observacoes || '';
        }

        const forms = await this.loadRpgFormularios(true);
        const targetDef = Array.isArray(target.criterios_definicao) && target.criterios_definicao.length > 0
            ? target.criterios_definicao
            : (window.RpgAvaliacaoUI ? window.RpgAvaliacaoUI.CRITERIA : []);

        const matchedForm = target.formulario_id
            ? forms.find(f => Number(f.id) === Number(target.formulario_id))
            : null;

        const sameCriteriaIds = matchedForm && Array.isArray(matchedForm.criterios)
            && matchedForm.criterios.length === targetDef.length
            && matchedForm.criterios.every((c, idx) => c.id === targetDef[idx]?.id);

        if (sameCriteriaIds) {
            this.rpgSelectedFormularioId = Number(matchedForm.id);
        } else {
            this.rpgEditingSnapshotForm = {
                id: target.formulario_id ? Number(target.formulario_id) : null,
                nome: target.formulario_nome || 'Questionário Original',
                modalidade_id: target.modalidade_id || null,
                modalidade_nome: target.modalidade_nome || null,
                criterios: targetDef.map(c => ({ ...c }))
            };
            this.rpgSelectedFormularioId = '__snapshot__';
        }

        this.populateRpgFormularioSelect();
        this.syncRpgModalHeaderInfo();

        const btnGerenciarModal = document.getElementById('btn-gerenciar-rpg-formularios-modal');
        if (btnGerenciarModal) {
            const canManage = !window.AuthModule || AuthModule.can('manage_conquistas') || AuthModule.can('promote_faixas');
            btnGerenciarModal.style.display = canManage ? 'inline-flex' : 'none';
        }

        const btnCarregarUltima = document.getElementById('btn-rpg-carregar-ultima');
        if (btnCarregarUltima) btnCarregarUltima.style.display = 'none';

        const activeCriteria = this.getActiveRpgCriteria();
        const maxScale = window.RpgAvaliacaoUI?.CRITERIA_MAX || 10;
        const criteriosEdit = {};
        activeCriteria.forEach((c) => {
            const rawVal = target.criterios && target.criterios[c.id] !== undefined ? Number(target.criterios[c.id]) : 0;
            criteriosEdit[c.id] = Math.max(0, Math.min(maxScale, isNaN(rawVal) ? 0 : Math.round(rawVal)));
        });

        this.rpgFormState = {
            apto_sparring: Boolean(target.apto_sparring),
            criterios: criteriosEdit
        };

        const btnSubmit = document.getElementById('btn-salvar-desempenho');
        if (btnSubmit) {
            btnSubmit.disabled = false;
            btnSubmit.innerHTML = '💾 Salvar Alterações';
        }

        this.syncRpgSparringButtonsUi();
        this.renderRpgFormCriteria();
        this.updateRpgLiveScoreboard();

        UI.openModal('modal-avaliacao-desempenho');
    },

    onRpgFormularioChange(formId) {
        this.rpgSelectedFormularioId = formId === '__snapshot__'
            ? '__snapshot__'
            : (formId ? Number(formId) : null);
        const activeCriteria = this.getActiveRpgCriteria();
        const prevScores = this.rpgFormState?.criterios || {};
        const nextScores = {};
        const sparringCap = window.RpgAvaliacaoUI?.SPARRING_CAP || 6;

        activeCriteria.forEach((c) => {
            let val = prevScores[c.id] !== undefined ? Number(prevScores[c.id]) : 0;
            if (isNaN(val) || val < 0) val = 0;
            if (this.rpgFormState?.apto_sparring === false && c.isSparring && val > sparringCap) {
                val = sparringCap;
            }
            nextScores[c.id] = val;
        });

        this.rpgFormState.criterios = nextScores;
        this.syncRpgModalHeaderInfo();
        this.renderRpgFormCriteria();
        this.updateRpgLiveScoreboard();
    },

    carregarUltimaRpgNoFormulario() {
        const ultima = this.currentData?.avaliacao_rpg?.atual;
        const rpgUI = window.RpgAvaliacaoUI;
        if (!ultima || !rpgUI) return;
        const maxScale = rpgUI.CRITERIA_MAX || 10;
        const activeCriteria = this.getActiveRpgCriteria();

        const baseCriterios = {};
        activeCriteria.forEach((c) => {
            const val = ultima.criterios && ultima.criterios[c.id] !== undefined ? Number(ultima.criterios[c.id]) : 0;
            baseCriterios[c.id] = Math.max(0, Math.min(maxScale, isNaN(val) ? 0 : val));
        });

        this.rpgFormState.criterios = baseCriterios;
        this.setRpgAptoSparring(Boolean(ultima.apto_sparring));
        UI.showToast('Última avaliação RPG carregada como base!', 'info');
    },

    syncRpgSparringButtonsUi() {
        const btnSim = document.getElementById('btn-sparring-sim');
        const btnNao = document.getElementById('btn-sparring-nao');
        const lockAlert = document.getElementById('rpg-sparring-lock-alert');
        const st = this.rpgFormState.apto_sparring;

        if (btnSim) btnSim.classList.toggle('active-sim', st === true);
        if (btnNao) btnNao.classList.toggle('active-nao', st === false);
        if (lockAlert) lockAlert.style.display = st === false ? 'flex' : 'none';
    },

    setRpgAptoSparring(isApto) {
        this.rpgFormState.apto_sparring = Boolean(isApto);
        const rpgUI = window.RpgAvaliacaoUI;
        const sparringCap = rpgUI?.SPARRING_CAP || 6;
        const activeCriteria = this.getActiveRpgCriteria();

        if (!this.rpgFormState.apto_sparring && rpgUI) {
            let ajustados = false;
            activeCriteria.forEach((c) => {
                if (c.isSparring && Number(this.rpgFormState.criterios[c.id] || 0) > sparringCap) {
                    this.rpgFormState.criterios[c.id] = sparringCap;
                    ajustados = true;
                }
            });
            if (ajustados) {
                UI.showToast(`Critérios [SPARRING] limitados a ${sparringCap} pontos para simulado controlado.`, 'warning');
            }
        }

        this.syncRpgSparringButtonsUi();
        this.renderRpgFormCriteria();
        this.updateRpgLiveScoreboard();
    },

    setRpgCriterionScore(criterionId, val) {
        const rpgUI = window.RpgAvaliacaoUI;
        if (!rpgUI) return;
        const activeCriteria = this.getActiveRpgCriteria();
        const criterion = activeCriteria.find(c => c.id === criterionId);
        if (!criterion) return;

        const maxScale = rpgUI.CRITERIA_MAX || 10;
        const sparringCap = rpgUI.SPARRING_CAP || 6;
        let safeVal = Math.max(0, Math.min(maxScale, Math.round(Number(val) || 0)));
        if (this.rpgFormState.apto_sparring === false && criterion.isSparring && safeVal > sparringCap) {
            safeVal = sparringCap;
            UI.showToast(`Trava ativa: aluno não apto ao sparring possui teto máximo de ${sparringCap} neste critério.`, 'warning');
        }

        this.rpgFormState.criterios[criterionId] = safeVal;
        this.renderRpgFormCriteria();
        this.updateRpgLiveScoreboard();
    },

    renderRpgFormCriteria() {
        const container = document.getElementById('rpg-criterios-container');
        const rpgUI = window.RpgAvaliacaoUI;
        if (!container || !rpgUI) return;

        const activeCriteria = this.getActiveRpgCriteria();
        const maxScale = rpgUI.CRITERIA_MAX || 10;
        const sparringCap = rpgUI.SPARRING_CAP || 6;
        const scaleValues = Array.from({ length: maxScale + 1 }, (_, i) => i);
        const isSparLocked = this.rpgFormState.apto_sparring === false;
        const totals = rpgUI.calculateTotals(this.rpgFormState.criterios, this.rpgFormState.apto_sparring !== false, activeCriteria);

        container.innerHTML = rpgUI.PILLARS.map((pillar) => {
            const criteriaList = activeCriteria.filter(c => c.pilar === pillar.id);
            const subTotal = totals.pilares[pillar.id] || 0;

            return `
                <div class="rpg-pillar-card" style="border-left: 3px solid ${pillar.cor};">
                    <div class="rpg-pillar-card-header">
                        <div>
                            <h5>${UI.escapeHtml(pillar.nome)} <span style="font-size: 11px; color: #94a3b8; font-weight: 500;">(${criteriaList.length} ${criteriaList.length === 1 ? 'critério' : 'critérios'} → 20 pts)</span></h5>
                            <p>${UI.escapeHtml(pillar.subtitulo)}</p>
                        </div>
                        <span class="rpg-pillar-subtotal" style="color: ${pillar.cor};">${subTotal} / 20 pts</span>
                    </div>
                    ${criteriaList.map((c) => {
                        const curVal = Number(this.rpgFormState.criterios[c.id] || 0);
                        const landmarksHtml = c.landmarks
                            ? `<div class="rpg-landmarks-row">${Object.values(c.landmarks).map(txt => `<span class="rpg-landmark-chip">${UI.escapeHtml(txt)}</span>`).join('')}</div>`
                            : '';

                        return `
                            <div class="rpg-criterion-row">
                                <div class="rpg-criterion-top">
                                    <div class="rpg-criterion-head-line">
                                        <span class="rpg-criterion-name">
                                            <span>${Number(c.numero) || ''}. ${UI.escapeHtml(c.nome)}</span>
                                            ${c.isSparring ? `<span class="rpg-sparring-tag" title="Limitado ao máximo de ${sparringCap} pontos quando Apto para Sparring = Não">SPARRING</span>` : ''}
                                        </span>
                                        <span class="rpg-criterion-val-badge">${curVal}/${maxScale}</span>
                                    </div>
                                    <div class="rpg-seg-group" role="group" aria-label="${UI.escapeHtml(c.nome)}">
                                        ${scaleValues.map((n) => {
                                            const blocked = isSparLocked && c.isSparring && n > sparringCap;
                                            return `
                                                <button type="button"
                                                    class="rpg-seg-btn ${curVal === n ? 'active' : ''}"
                                                    data-criterion-id="${UI.escapeHtml(c.id)}"
                                                    data-val="${n}"
                                                    ${blocked ? `disabled title="Bloqueado (máx. ${sparringCap} para simulado controlado)"` : ''}>
                                                    ${n}
                                                </button>
                                            `;
                                        }).join('')}
                                    </div>
                                </div>
                                <div class="rpg-criterion-legend">
                                    <span>0: ${UI.escapeHtml(c.minLabel || 'Iniciante / Falha')}</span>
                                    <span style="text-align: right;">${maxScale}: ${UI.escapeHtml(c.maxLabel || 'Domínio Completo')}</span>
                                </div>
                                ${landmarksHtml}
                            </div>
                        `;
                    }).join('')}
                </div>
            `;
        }).join('');
    },

    updateRpgLiveScoreboard() {
        const rpgUI = window.RpgAvaliacaoUI;
        if (!rpgUI) return;

        const activeCriteria = this.getActiveRpgCriteria();
        const isSparAllowed = this.rpgFormState.apto_sparring !== false;
        const calc = rpgUI.calculateTotals(this.rpgFormState.criterios, isSparAllowed, activeCriteria);

        const rankWrap = document.getElementById('rpg-live-rank-wrap');
        const totalEl = document.getElementById('rpg-live-score-total');
        const sparPill = document.getElementById('rpg-live-sparring-pill');
        const stripEl = document.getElementById('rpg-live-pillars-strip');

        if (rankWrap) rankWrap.innerHTML = rpgUI.renderRankBadgeHtml(calc.rank.codigo, calc.rank.titulo, 'sm');
        if (totalEl) totalEl.innerHTML = `${calc.total}<span>/100</span>`;
        if (sparPill) {
            if (this.rpgFormState.apto_sparring === null) {
                sparPill.innerHTML = `<span class="rpg-sparring-pill restrito" style="opacity:0.85;">Defina Sparring</span>`;
            } else {
                sparPill.innerHTML = rpgUI.renderSparringBadgeHtml(this.rpgFormState.apto_sparring);
            }
        }
        if (stripEl) {
            stripEl.innerHTML = rpgUI.PILLARS.map(p => `
                <div class="rpg-live-pillar-chip">
                    <span style="color: ${p.cor}; font-weight: 800;">${UI.escapeHtml(p.sigla)}</span>
                    <strong>${calc.pilares[p.id]}/20</strong>
                </div>
            `).join('');
        }
    },

    async submitAvaliacaoDesempenho(e) {
        e.preventDefault();
        if (this.rpgFormState.apto_sparring === null) {
            UI.showToast('Selecione se o aluno está Apto para Sparring (Sim ou Não).', 'warning');
            const scrollEl = document.querySelector('.rpg-modal-scroll-body');
            if (scrollEl) scrollEl.scrollTop = 0;
            return;
        }

        const alunoId = document.getElementById('desempenho-aluno-id').value;
        const editIdRaw = this.rpgEditingEvalId || document.getElementById('desempenho-edit-id')?.value;
        const editId = editIdRaw ? Number(editIdRaw) : null;
        const data_avaliacao = document.getElementById('desempenho-data').value;
        const observacoes_instrutor = (document.getElementById('desempenho-obs')?.value || '').trim();
        const useOriginalSnapshot = this.rpgSelectedFormularioId === '__snapshot__';
        const formulario_id = (!useOriginalSnapshot && this.rpgSelectedFormularioId)
            ? Number(this.rpgSelectedFormularioId)
            : null;

        const btn = document.getElementById('btn-salvar-desempenho');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<div class="spinner"></div> Salvando...`;
        }

        try {
            const payload = {
                modelo_avaliacao: 'rpg',
                data_avaliacao,
                apto_sparring: this.rpgFormState.apto_sparring,
                criterios: this.rpgFormState.criterios,
                observacoes_instrutor
            };
            if (useOriginalSnapshot) {
                payload.use_original_snapshot = true;
            } else if (formulario_id) {
                payload.formulario_id = formulario_id;
            }

            const res = editId
                ? await API.put(`/alunos/${alunoId}/avaliacoes-desempenho/${editId}`, payload)
                : await API.post(`/alunos/${alunoId}/avaliacoes-desempenho`, payload);

            if (!res.success) throw new Error(res.error || 'Erro ao registrar avaliação RPG.');

            UI.showToast(res.message || (editId ? 'Avaliação Técnica RPG atualizada com sucesso!' : 'Avaliação Técnica RPG registrada com sucesso!'), 'success');
            this.rpgEditingEvalId = null;
            this.rpgEditingSnapshotForm = null;
            UI.closeModal('modal-avaliacao-desempenho');

            await this.openDossier(this.currentAlunoId);
            this.switchTab('desempenho');
            if (window.AlunosModule) AlunosModule.loadAlunos();

        } catch (err) {
            UI.showToast('Erro ao salvar avaliação: ' + err.message, 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = editId ? '💾 Salvar Alterações' : '💾 Salvar Avaliação RPG';
            }
        }
    },

    // =========================================================================
    // 8B. GESTÃO DE QUESTIONÁRIOS RPG PERSONALIZÁVEIS (MULTI-MODALIDADE)
    // =========================================================================
    async openModalRpgFormularios(fromEvalModal = false) {
        this.rpgFormulariosOpenedFromEval = Boolean(fromEvalModal);
        this.rpgFormEditorState = null;
        await Promise.all([
            this.loadRpgFormularios(true),
            this.loadModalidadesForRpg()
        ]);
        this.renderRpgFormulariosModal();
        UI.openModal('modal-rpg-formularios');
    },

    closeModalRpgFormularios() {
        UI.closeModal('modal-rpg-formularios');
        this.rpgFormEditorState = null;
    },

    startCreateRpgFormulario() {
        const rpgUI = window.RpgAvaliacaoUI;
        const pilares = rpgUI ? rpgUI.PILLARS : [];
        const criterios = pilares.map((p, idx) => ({
            id: `criterio_${p.id}_1`,
            pilar: p.id,
            nome: `Critério de ${p.nome} #1`,
            minLabel: 'Iniciante / Falha',
            maxLabel: 'Domínio Completo',
            isSparring: false,
            numero: idx + 1
        }));

        this.rpgFormEditorState = {
            id: null,
            nome: '',
            descricao: '',
            modalidade_id: '',
            is_padrao: false,
            criterios
        };
        this.renderRpgFormulariosModal();
    },

    startEditRpgFormulario(formId) {
        const target = (this.rpgFormularios || []).find(f => String(f.id) === String(formId));
        if (!target) return;
        this.rpgFormEditorState = {
            id: Number(target.id),
            nome: target.nome || '',
            descricao: target.descricao || '',
            modalidade_id: target.modalidade_id ? String(target.modalidade_id) : '',
            is_padrao: Boolean(target.is_padrao),
            criterios: (target.criterios || []).map(c => ({ ...c }))
        };
        this.renderRpgFormulariosModal();
    },

    duplicateRpgFormulario(formId) {
        const target = (this.rpgFormularios || []).find(f => String(f.id) === String(formId));
        if (!target) return;
        this.rpgFormEditorState = {
            id: null,
            nome: `${target.nome} (Cópia)`,
            descricao: target.descricao || '',
            modalidade_id: '',
            is_padrao: false,
            criterios: (target.criterios || []).map(c => ({ ...c }))
        };
        this.renderRpgFormulariosModal();
    },

    syncRpgEditorDomToState() {
        if (!this.rpgFormEditorState) return;
        const nomeEl = document.getElementById('rpg-editor-nome');
        const modEl = document.getElementById('rpg-editor-modalidade');
        const descEl = document.getElementById('rpg-editor-descricao');
        const padraoEl = document.getElementById('rpg-editor-padrao');

        if (nomeEl) this.rpgFormEditorState.nome = nomeEl.value;
        if (modEl) this.rpgFormEditorState.modalidade_id = modEl.value;
        if (descEl) this.rpgFormEditorState.descricao = descEl.value;
        if (padraoEl) this.rpgFormEditorState.is_padrao = padraoEl.checked;

        document.querySelectorAll('.rpg-editor-criterion-row[data-pilar][data-idx]').forEach((rowEl) => {
            const pilar = rowEl.getAttribute('data-pilar');
            const pIdx = Number(rowEl.getAttribute('data-idx'));
            const pillarItems = this.rpgFormEditorState.criterios.filter(c => c.pilar === pilar);
            const item = pillarItems[pIdx];
            if (!item) return;

            const critNomeEl = rowEl.querySelector('.rpg-edit-crit-nome');
            const critMinEl = rowEl.querySelector('.rpg-edit-crit-min');
            const critMaxEl = rowEl.querySelector('.rpg-edit-crit-max');
            const critSparEl = rowEl.querySelector('.rpg-edit-crit-sparring');

            if (critNomeEl) item.nome = critNomeEl.value;
            if (critMinEl) item.minLabel = critMinEl.value;
            if (critMaxEl) item.maxLabel = critMaxEl.value;
            if (critSparEl) item.isSparring = critSparEl.checked;
        });
    },

    addRpgEditorCriterion(pilarId) {
        if (!this.rpgFormEditorState || !pilarId) return;
        this.syncRpgEditorDomToState();
        const pillarList = this.rpgFormEditorState.criterios.filter(c => c.pilar === pilarId);
        if (pillarList.length >= 8) {
            UI.showToast('Cada pilar aceita no máximo 8 critérios.', 'warning');
            return;
        }
        this.rpgFormEditorState.criterios.push({
            id: '',
            pilar: pilarId,
            nome: '',
            minLabel: 'Iniciante / Falha',
            maxLabel: 'Domínio Completo',
            isSparring: false
        });
        this.renderRpgFormulariosModal();
    },

    removeRpgEditorCriterion(pilarId, pIdx) {
        if (!this.rpgFormEditorState || !pilarId) return;
        this.syncRpgEditorDomToState();
        const pillarList = this.rpgFormEditorState.criterios.filter(c => c.pilar === pilarId);
        if (pillarList.length <= 1) {
            UI.showToast('Cada pilar precisa ter pelo menos 1 critério para manter os 5 atributos RPG.', 'warning');
            return;
        }
        const targetObj = pillarList[pIdx];
        if (!targetObj) return;
        const globalIdx = this.rpgFormEditorState.criterios.indexOf(targetObj);
        if (globalIdx >= 0) {
            this.rpgFormEditorState.criterios.splice(globalIdx, 1);
            this.renderRpgFormulariosModal();
        }
    },

    moveRpgEditorCriterion(pilarId, pIdx, delta) {
        if (!this.rpgFormEditorState || !pilarId) return;
        this.syncRpgEditorDomToState();
        const pillarList = this.rpgFormEditorState.criterios.filter(c => c.pilar === pilarId);
        const nextIdx = pIdx + delta;
        if (nextIdx < 0 || nextIdx >= pillarList.length) return;

        const aObj = pillarList[pIdx];
        const bObj = pillarList[nextIdx];
        const gA = this.rpgFormEditorState.criterios.indexOf(aObj);
        const gB = this.rpgFormEditorState.criterios.indexOf(bObj);
        if (gA >= 0 && gB >= 0) {
            this.rpgFormEditorState.criterios[gA] = bObj;
            this.rpgFormEditorState.criterios[gB] = aObj;
            this.renderRpgFormulariosModal();
        }
    },

    async saveRpgFormulario() {
        if (!this.rpgFormEditorState) return;
        this.syncRpgEditorDomToState();

        const state = this.rpgFormEditorState;
        const nome = String(state.nome || '').trim();
        if (nome.length < 3) {
            UI.showToast('Informe um nome com pelo menos 3 caracteres para o questionário.', 'warning');
            return;
        }

        const rpgUI = window.RpgAvaliacaoUI;
        const pillars = rpgUI ? rpgUI.PILLARS : [];
        const ordered = [];
        for (const p of pillars) {
            const pItems = state.criterios.filter(c => c.pilar === p.id);
            if (pItems.length < 1) {
                UI.showToast(`O pilar "${p.nome}" precisa ter ao menos 1 critério.`, 'warning');
                return;
            }
            for (const c of pItems) {
                if (String(c.nome || '').trim().length < 2) {
                    UI.showToast(`Preencha o nome de todos os critérios em "${p.nome}".`, 'warning');
                    return;
                }
                ordered.push({
                    id: c.id || undefined,
                    pilar: p.id,
                    nome: String(c.nome || '').trim(),
                    minLabel: String(c.minLabel || 'Iniciante / Falha').trim(),
                    maxLabel: String(c.maxLabel || 'Domínio Completo').trim(),
                    isSparring: Boolean(c.isSparring)
                });
            }
        }

        const payload = {
            nome,
            descricao: String(state.descricao || '').trim() || null,
            modalidade_id: state.modalidade_id ? Number(state.modalidade_id) : null,
            is_padrao: Boolean(state.is_padrao),
            criterios: ordered
        };

        const btn = document.getElementById('btn-salvar-rpg-formulario');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<div class="spinner"></div> Salvando...';
        }

        try {
            const res = state.id
                ? await API.put(`/rpg-formularios/${state.id}`, payload)
                : await API.post('/rpg-formularios', payload);

            if (!res || !res.success) {
                throw new Error(res?.error || 'Erro ao salvar questionário RPG.');
            }

            UI.showToast(res.message || 'Questionário RPG salvo com sucesso!', 'success');
            await this.loadRpgFormularios(true);

            const savedId = res.data?.id ? Number(res.data.id) : null;
            this.rpgFormEditorState = null;

            if (this.rpgFormulariosOpenedFromEval && savedId) {
                this.rpgSelectedFormularioId = savedId;
                this.populateRpgFormularioSelect();
                this.onRpgFormularioChange(savedId);
                this.closeModalRpgFormularios();
            } else {
                this.renderRpgFormulariosModal();
            }
        } catch (err) {
            UI.showToast(err.message || 'Erro ao salvar questionário RPG.', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = '💾 Salvar Questionário RPG';
            }
        }
    },

    async deleteRpgFormulario(formId) {
        const target = (this.rpgFormularios || []).find(f => String(f.id) === String(formId));
        if (!target) return;
        const ok = await UI.confirm(`Deseja remover o questionário "${target.nome}"? As avaliações antigas já aplicadas permanecem intactas no histórico.`);
        if (!ok) return;

        try {
            const res = await API.delete(`/rpg-formularios/${Number(formId)}`);
            if (!res || !res.success) throw new Error(res?.error || 'Erro ao remover questionário.');
            UI.showToast(res.message || 'Questionário RPG removido.', 'success');
            await this.loadRpgFormularios(true);
            if (String(this.rpgSelectedFormularioId) === String(formId)) {
                const fallback = this.rpgFormularios.find(f => f.is_padrao) || this.rpgFormularios[0] || null;
                this.rpgSelectedFormularioId = fallback ? fallback.id : null;
            }
            this.populateRpgFormularioSelect();
            this.renderRpgFormulariosModal();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao remover questionário RPG.', 'error');
        }
    },

    renderRpgFormulariosModal() {
        const body = document.getElementById('rpg-formularios-body');
        if (!body) return;
        const rpgUI = window.RpgAvaliacaoUI;
        const pillars = rpgUI ? rpgUI.PILLARS : [];

        if (!this.rpgFormEditorState) {
            const forms = this.rpgFormularios || [];
            body.innerHTML = `
                <div class="rpg-form-list-header">
                    <div>
                        <strong style="color: #f8fafc; font-size: 14px;">Questionários Disponíveis (${forms.length})</strong>
                        <p style="margin: 2px 0 0 0; font-size: 12px; color: var(--text-muted);">Cada questionário alimenta os mesmos 5 atributos RPG (0–20 pts cada • Score 0–100).</p>
                    </div>
                    <button type="button" class="btn btn-primary btn-sm" data-rpg-action="new-form" style="min-height: 38px;">
                        + Novo Questionário
                    </button>
                </div>

                <div class="rpg-form-card-grid">
                    ${forms.map((f) => {
                        const modName = f.modalidade_nome || 'Todas as Modalidades';
                        const qtd = Array.isArray(f.criterios) ? f.criterios.length : (f.total_criterios || 0);
                        return `
                            <div class="rpg-form-card ${f.is_padrao ? 'is-default' : ''}">
                                <div>
                                    <div class="rpg-form-card-top">
                                        <span class="rpg-form-badge-modality">${UI.escapeHtml(modName)}</span>
                                        ${f.is_padrao ? '<span class="rpg-form-badge-default">★ Padrão</span>' : ''}
                                    </div>
                                    <h4 style="margin: 8px 0 4px 0; font-size: 15px; color: #ffffff;">${UI.escapeHtml(f.nome)}</h4>
                                    <p style="margin: 0 0 10px 0; font-size: 12px; color: #94a3b8; line-height: 1.4;">
                                        ${UI.escapeHtml(f.descricao || `${qtd} critérios distribuídos nos 5 pilares RPG.`)}
                                    </p>
                                    <div class="rpg-form-pillar-chips">
                                        ${pillars.map((p) => {
                                            const count = (f.criterios || []).filter(c => c.pilar === p.id).length;
                                            return `<span class="rpg-form-pillar-chip" style="border-color: ${p.cor}44;"><strong style="color: ${p.cor};">${UI.escapeHtml(p.sigla)}</strong> ${count}</span>`;
                                        }).join('')}
                                    </div>
                                </div>
                                <div class="rpg-form-card-actions">
                                    <button type="button" class="btn btn-secondary btn-sm" data-rpg-action="edit-form" data-form-id="${Number(f.id)}" style="font-size: 11.5px; padding: 5px 10px;">
                                        ✏️ Editar
                                    </button>
                                    <button type="button" class="btn btn-secondary btn-sm" data-rpg-action="dup-form" data-form-id="${Number(f.id)}" style="font-size: 11.5px; padding: 5px 10px;">
                                        ⧉ Duplicar
                                    </button>
                                    ${forms.length > 1 ? `
                                        <button type="button" class="btn btn-secondary btn-sm" data-rpg-action="del-form" data-form-id="${Number(f.id)}" style="font-size: 11.5px; padding: 5px 10px; color: #fca5a5; border-color: rgba(239,68,68,0.35); margin-left: auto;">
                                            Excluir
                                        </button>
                                    ` : ''}
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            `;
            return;
        }

        const ed = this.rpgFormEditorState;
        const modalidades = Array.isArray(this.modalidadesCache) ? this.modalidadesCache : [];
        const totalCrits = ed.criterios.length;

        body.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 14px; flex-wrap: wrap;">
                <button type="button" class="btn btn-secondary btn-sm" data-rpg-action="back-list">
                    ← Voltar para Lista
                </button>
                <span style="font-size: 12px; color: #7dd3fc; font-weight: 700;">
                    ${ed.id ? 'Editando Questionário RPG' : 'Novo Questionário RPG'} • ${totalCrits} critérios no total
                </span>
            </div>

            <div class="rpg-editor-metrics-banner">
                <strong>Sistema de Pontuação RPG Mantido:</strong> Todos os critérios são avaliados de <strong>0 a 10</strong>. Independentemente de quantos critérios você colocar em cada pilar (1 a 8), a pontuação de cada atributo é normalizada automaticamente para <strong>0 a 20 pts</strong> (Total <strong>0 a 100 pts</strong> • Ranks D a S).
            </div>

            <div class="rpg-editor-meta-grid">
                <div class="form-group" style="margin: 0;">
                    <label class="form-label" for="rpg-editor-nome">Nome do Questionário <span class="required">*</span></label>
                    <input type="text" id="rpg-editor-nome" class="form-input" maxlength="120" value="${UI.escapeHtml(ed.nome)}" placeholder="Ex: Jiu-Jitsu Brasileiro — Fundamentos">
                </div>
                <div class="form-group" style="margin: 0;">
                    <label class="form-label" for="rpg-editor-modalidade">Modalidade Vinculada</label>
                    <select id="rpg-editor-modalidade" class="form-select">
                        <option value="" ${!ed.modalidade_id ? 'selected' : ''}>Todas as Modalidades (Genérico)</option>
                        ${modalidades.map((m) => `
                            <option value="${Number(m.id)}" ${String(ed.modalidade_id) === String(m.id) ? 'selected' : ''}>${UI.escapeHtml(m.nome)}</option>
                        `).join('')}
                    </select>
                </div>
            </div>

            <div style="display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-bottom: 14px;">
                <div class="form-group" style="margin: 0; flex: 1; min-width: 240px;">
                    <label class="form-label" for="rpg-editor-descricao">Descrição (Opcional)</label>
                    <input type="text" id="rpg-editor-descricao" class="form-input" maxlength="500" value="${UI.escapeHtml(ed.descricao || '')}" placeholder="Ex: Ficha focada em passagens, guarda, raspagens e finalizações.">
                </div>
                <label style="display: inline-flex; align-items: center; gap: 8px; font-size: 12.5px; color: #e2e8f0; cursor: pointer; padding-top: 18px;">
                    <input type="checkbox" id="rpg-editor-padrao" ${ed.is_padrao ? 'checked' : ''}>
                    <span>Questionário padrão desta modalidade</span>
                </label>
            </div>

            ${pillars.map((p) => {
                const pItems = ed.criterios.filter(c => c.pilar === p.id);
                return `
                    <div class="rpg-editor-pillar-box" style="border-left: 3px solid ${p.cor};">
                        <div class="rpg-editor-pillar-head">
                            <div>
                                <strong style="color: ${p.cor}; font-size: 14px;">${UI.escapeHtml(p.nome)} (${UI.escapeHtml(p.sigla)})</strong>
                                <span style="font-size: 11.5px; color: #94a3b8; margin-left: 6px;">${pItems.length}/8 critérios → vale 20 pts</span>
                            </div>
                            <button type="button" class="btn btn-secondary btn-sm" data-rpg-action="add-crit" data-pilar="${UI.escapeHtml(p.id)}" ${pItems.length >= 8 ? 'disabled' : ''} style="font-size: 11.5px; padding: 4px 10px;">
                                + Adicionar Critério
                            </button>
                        </div>
                        ${pItems.map((c, idx) => `
                            <div class="rpg-editor-criterion-row" data-pilar="${UI.escapeHtml(p.id)}" data-idx="${idx}">
                                <div class="rpg-editor-criterion-main">
                                    <span style="font-size: 12px; font-weight: 800; color: ${p.cor}; min-width: 24px;">#${idx + 1}</span>
                                    <input type="text" class="form-input rpg-edit-crit-nome" maxlength="120" value="${UI.escapeHtml(c.nome || '')}" placeholder="Nome do critério (ex: Passagem de Guarda)" style="flex: 1; min-width: 200px;">
                                    <div style="display: inline-flex; gap: 4px;">
                                        <button type="button" class="btn btn-secondary btn-sm" data-rpg-action="up-crit" data-pilar="${UI.escapeHtml(p.id)}" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''} title="Mover para cima" style="padding: 4px 8px; font-size: 11px;">↑</button>
                                        <button type="button" class="btn btn-secondary btn-sm" data-rpg-action="down-crit" data-pilar="${UI.escapeHtml(p.id)}" data-idx="${idx}" ${idx === pItems.length - 1 ? 'disabled' : ''} title="Mover para baixo" style="padding: 4px 8px; font-size: 11px;">↓</button>
                                        <button type="button" class="btn btn-secondary btn-sm" data-rpg-action="rem-crit" data-pilar="${UI.escapeHtml(p.id)}" data-idx="${idx}" ${pItems.length <= 1 ? 'disabled' : ''} title="Remover critério" style="padding: 4px 8px; font-size: 11px; color: #fca5a5;">✕</button>
                                    </div>
                                </div>
                                <div class="rpg-editor-criterion-labels">
                                    <input type="text" class="form-input rpg-edit-crit-min" maxlength="120" value="${UI.escapeHtml(c.minLabel || '')}" placeholder="Legenda nota 0 (ex: Iniciante / Falha)" style="font-size: 12px;">
                                    <input type="text" class="form-input rpg-edit-crit-max" maxlength="120" value="${UI.escapeHtml(c.maxLabel || '')}" placeholder="Legenda nota 10 (ex: Domínio Completo)" style="font-size: 12px;">
                                    <label style="display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: #fbbf24; white-space: nowrap; cursor: pointer;">
                                        <input type="checkbox" class="rpg-edit-crit-sparring" ${c.isSparring ? 'checked' : ''}>
                                        <span>Sparring (teto 6)</span>
                                    </label>
                                </div>
                            </div>
                        `).join('')}
                    </div>
                `;
            }).join('')}

            <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: 16px; padding-top: 12px; border-top: 1px solid rgba(148,163,184,0.18);">
                <button type="button" class="btn btn-secondary" data-rpg-action="back-list">Cancelar</button>
                <button type="button" class="btn btn-primary" id="btn-salvar-rpg-formulario" data-rpg-action="save-form">
                    💾 Salvar Questionário RPG
                </button>
            </div>
        `;
    },

    async deleteAvaliacaoDesempenho(evalId) {
        if (!confirm('Deseja realmente excluir este registro de avaliação de desempenho?')) return;

        try {
            const res = await API.delete(`/alunos/${this.currentAlunoId}/avaliacoes-desempenho/${evalId}`);
            if (!res.success) throw new Error(res.error || 'Erro ao excluir.');

            UI.showToast('Avaliação excluída com sucesso.', 'success');
            await this.openDossier(this.currentAlunoId);
            this.switchTab('desempenho');
            if (window.AlunosModule) AlunosModule.loadAlunos();
        } catch (err) {
            UI.showToast('Erro ao excluir avaliação: ' + err.message, 'error');
        }
    },

    conquistaModalMode: 'grant', // 'grant' | 'edit_award' | 'create_model' | 'edit_model'
    DEFAULT_CONQUISTA_ICON: '/assets/icones-conquistas/luvas-vermelhas.webp',

    isConquistaImageIcon(icone) {
        if (typeof icone !== 'string') return false;
        const trimmed = icone.trim();
        if (!trimmed || trimmed.includes('..') || trimmed.length > 255) return false;
        return /^\/(uploads\/(conquistas|alunos|wiki)|assets\/icones-conquistas)\/[a-zA-Z0-9._-]+\.(png|jpe?g|webp|gif)$/i.test(trimmed);
    },

    renderConquistaIconHtml(icone, altText = 'Ícone da conquista', imgClass = 'conquista-icone-img') {
        const val = String(icone || '').trim() || this.DEFAULT_CONQUISTA_ICON;
        if (this.isConquistaImageIcon(val)) {
            const safeUrl = UI.getSafeImageUrl(val, '');
            if (safeUrl) {
                return `<img src="${safeUrl}" alt="${UI.escapeHtml(altText || 'Conquista')}" class="${UI.escapeHtml(imgClass)}" loading="lazy">`;
            }
        }
        return `<span>${UI.escapeHtml(val)}</span>`;
    },

    setConquistaIconValue(val, opts = {}) {
        const cleanVal = String(val || '').trim() || this.DEFAULT_CONQUISTA_ICON;
        const hiddenInput = document.getElementById('conquista-prof-icone');
        const textInput = document.getElementById('conquista-prof-icone-texto');
        const previewBox = document.getElementById('conquista-prof-icone-preview');
        const removeBtn = document.getElementById('btn-remove-conquista-icone');
        const isImg = this.isConquistaImageIcon(cleanVal);
        const isUploadedImg = isImg && cleanVal.startsWith('/uploads/');

        if (hiddenInput) hiddenInput.value = cleanVal;
        if (previewBox) {
            previewBox.innerHTML = this.renderConquistaIconHtml(cleanVal, 'Pré-visualização do ícone', 'conquista-icone-img');
        }
        if (removeBtn) {
            removeBtn.style.display = isUploadedImg ? 'inline-flex' : 'none';
        }
        if (textInput && !opts.fromTextInput) {
            textInput.value = isImg ? '' : cleanVal;
        }
        document.querySelectorAll('#conquista-prof-emoji-picker .conquista-emoji-btn').forEach((btn) => {
            const btnVal = btn.getAttribute('data-icon') || btn.getAttribute('data-emoji') || '';
            btn.classList.toggle('active', cleanVal === btnVal);
        });
    },

    async uploadConquistaIconFile(file) {
        const allowedTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
        if (!allowedTypes.includes(file.type)) {
            UI.showToast('Formato inválido. Use PNG, JPG, WEBP ou GIF.', 'warning');
            return;
        }
        if (file.size > 2 * 1024 * 1024) {
            UI.showToast('A imagem do ícone deve ter no máximo 2MB.', 'warning');
            return;
        }

        const btn = document.getElementById('btn-upload-conquista-icone');
        const origHtml = btn ? btn.innerHTML : '📤 Enviar Imagem';
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Enviando...';
        }

        try {
            const formData = new FormData();
            formData.append('icone', file);

            const token = typeof API !== 'undefined' && API.getToken ? API.getToken() : localStorage.getItem('procombate_token');
            const res = await fetch('/api/alunos/conquistas-upload-icone', {
                method: 'POST',
                headers: token ? { 'Authorization': `Bearer ${token}` } : {},
                body: formData
            });
            const data = await res.json();
            if (!res.ok || !data.success || !data.url) {
                throw new Error(data.error || 'Falha ao enviar ícone.');
            }

            this.setConquistaIconValue(data.url);
            UI.showToast(data.message || 'Ícone enviado com sucesso!', 'success');
        } catch (err) {
            UI.showToast(err.message || 'Erro no upload do ícone.', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = origHtml;
            }
        }
    },

    getConquistaAllPresets() {
        const defaults = [
            { codigo: 'primeira_luta', titulo: 'Primeira Luta', icone: '/assets/icones-conquistas/luvas-vermelhas.webp', categoria: 'Lutas', cor_hex: '#f59e0b', descricao: 'Realizou sua primeira luta oficial representando a equipe.' },
            { codigo: 'seis_lutas', titulo: '6 Lutas Oficiais', icone: '/assets/icones-conquistas/lutador-6-estrelas.webp', categoria: 'Lutas', cor_hex: '#ef4444', descricao: 'Alcançou a marca de 6 lutas oficiais no cartel.' },
            { codigo: 'seis_vitorias_seguidas', titulo: '6 Vitórias Consecutivas', icone: '/assets/icones-conquistas/luvas-douradas.webp', categoria: 'Vitórias', cor_hex: '#a855f7', descricao: 'Sequência dominante de 6 vitórias consecutivas no ringue.' }
        ];
        const builtin = Array.isArray(this.currentData?.conquistas_presets) && this.currentData.conquistas_presets.length > 0
            ? this.currentData.conquistas_presets
            : defaults;
        const custom = Array.isArray(this.currentData?.conquistas_modelos_custom)
            ? this.currentData.conquistas_modelos_custom
            : [];
        return { builtin, custom };
    },

    renderConquistaPresetsAndCustom() {
        const { builtin, custom } = this.getConquistaAllPresets();
        const presetsWrap = document.getElementById('conquista-prof-presets');
        if (presetsWrap) {
            presetsWrap.innerHTML = builtin.map((p) => {
                const cor = UI.sanitizeColor(p.cor_hex, '#f59e0b');
                return `
                    <button type="button" class="conquista-preset-chip" data-preset-code="${UI.escapeHtml(p.codigo)}" style="border-color: ${cor}55;">
                        ${this.renderConquistaIconHtml(p.icone, p.titulo, 'conquista-chip-icone-img')}
                        <span>${UI.escapeHtml(p.titulo)}</span>
                    </button>
                `;
            }).join('');
        }

        const customWrap = document.getElementById('conquista-prof-custom-presets');
        if (customWrap) {
            if (custom.length === 0) {
                customWrap.innerHTML = `<span style="font-size: 11.5px; color: var(--text-muted);">Nenhum modelo personalizado criado ainda. Clique em "+ Criar Novo Modelo" ou marque a caixa abaixo ao salvar.</span>`;
            } else {
                customWrap.innerHTML = custom.map((m) => {
                    const cor = UI.sanitizeColor(m.cor_hex, '#38bdf8');
                    const mid = Number(m.id);
                    return `
                        <div class="conquista-custom-chip-wrap" style="border-color: ${cor}55;">
                            <button type="button" class="conquista-preset-chip custom-apply" onclick="AlunoDetalhesModule.applyConquistaPreset('${UI.escapeHtml(m.codigo)}')" title="${UI.escapeHtml(m.descricao || m.titulo)}">
                                ${this.renderConquistaIconHtml(m.icone, m.titulo, 'conquista-chip-icone-img')}
                                <span>${UI.escapeHtml(m.titulo)}</span>
                            </button>
                            <button type="button" class="conquista-chip-action-btn edit" onclick="AlunoDetalhesModule.startEditCustomConquistaModelo(${mid})" title="Editar modelo">✏️</button>
                            <button type="button" class="conquista-chip-action-btn del" onclick="AlunoDetalhesModule.deleteCustomConquistaModelo(${mid})" title="Excluir modelo">&times;</button>
                        </div>
                    `;
                }).join('');
            }
        }
    },

    setConquistaModalMode(mode) {
        this.conquistaModalMode = mode;
        const tituloModal = document.getElementById('modal-conquista-prof-titulo');
        const banner = document.getElementById('conquista-prof-mode-banner');
        const bannerText = document.getElementById('conquista-prof-mode-banner-text');
        const atalhosSec = document.getElementById('conquista-prof-atalhos-section');
        const dataWrap = document.getElementById('conquista-prof-data-wrap');
        const dataInput = document.getElementById('conquista-prof-data');
        const salvarModeloWrap = document.getElementById('conquista-prof-salvar-modelo-wrap');
        const btnSubmit = document.getElementById('btn-salvar-conquista-prof');

        const isModelMode = mode === 'create_model' || mode === 'edit_model';
        const isEditAward = mode === 'edit_award';

        if (tituloModal) {
            if (mode === 'edit_award') tituloModal.textContent = 'Editar Conquista do Atleta';
            else if (mode === 'create_model') tituloModal.textContent = 'Criar Novo Modelo de Conquista';
            else if (mode === 'edit_model') tituloModal.textContent = 'Editar Modelo de Conquista';
            else tituloModal.textContent = 'Adicionar Conquista de Luta / Honraria';
        }
        if (banner) banner.style.display = isModelMode ? 'flex' : 'none';
        if (bannerText) {
            bannerText.textContent = mode === 'edit_model'
                ? 'Editando modelo personalizado reutilizável'
                : 'Criando novo modelo personalizado reutilizável';
        }
        if (atalhosSec) atalhosSec.style.display = (isModelMode || isEditAward) ? 'none' : 'block';
        if (dataWrap) dataWrap.style.display = isModelMode ? 'none' : 'block';
        if (dataInput) dataInput.required = !isModelMode;
        if (salvarModeloWrap) salvarModeloWrap.style.display = mode === 'grant' ? 'inline-flex' : 'none';
        if (btnSubmit) {
            if (mode === 'edit_award') btnSubmit.textContent = 'Salvar Alterações';
            else if (mode === 'create_model') btnSubmit.textContent = 'Salvar Novo Modelo';
            else if (mode === 'edit_model') btnSubmit.textContent = 'Atualizar Modelo';
            else btnSubmit.textContent = 'Salvar Conquista';
        }
    },

    openModalConquistaProfessor(alunoId) {
        const idTarget = Number(alunoId || this.currentAlunoId);
        const aluno = this.currentData?.aluno || {};
        const nomeFmt = window.AlunosModule?.formatNomeDisplay
            ? AlunosModule.formatNomeDisplay(aluno.nome_completo || '')
            : (aluno.nome_completo || 'Atleta');

        const form = document.getElementById('form-conquista-professor');
        if (form) form.reset();

        document.getElementById('conquista-prof-aluno-id').value = String(idTarget);
        document.getElementById('conquista-prof-preset-code').value = '';
        document.getElementById('conquista-prof-edit-id').value = '';
        document.getElementById('conquista-prof-modelo-edit-id').value = '';
        document.getElementById('conquista-prof-data').value = new Date().toISOString().split('T')[0];
        this.setConquistaIconValue(this.DEFAULT_CONQUISTA_ICON);

        const sub = document.getElementById('conquista-prof-aluno-sub');
        if (sub) {
            sub.textContent = `Atleta: ${nomeFmt} • Exibida no quadro de conquistas do aluno e notifica via WhatsApp/E-mail`;
        }

        this.renderConquistaPresetsAndCustom();
        this.setConquistaModalMode('grant');
        UI.openModal('modal-conquista-professor');
    },

    openEditConquistaProfessor(conquistaId) {
        const list = Array.isArray(this.currentData?.conquistas_professor) ? this.currentData.conquistas_professor : [];
        const item = list.find(c => Number(c.id) === Number(conquistaId));
        if (!item) return;

        const aluno = this.currentData?.aluno || {};
        const nomeFmt = window.AlunosModule?.formatNomeDisplay
            ? AlunosModule.formatNomeDisplay(aluno.nome_completo || '')
            : (aluno.nome_completo || 'Atleta');

        document.getElementById('conquista-prof-aluno-id').value = String(item.aluno_id || this.currentAlunoId);
        document.getElementById('conquista-prof-edit-id').value = String(item.id);
        document.getElementById('conquista-prof-modelo-edit-id').value = '';
        document.getElementById('conquista-prof-preset-code').value = item.codigo_preset || '';
        document.getElementById('conquista-prof-titulo').value = item.titulo || '';
        document.getElementById('conquista-prof-descricao').value = item.descricao || '';
        document.getElementById('conquista-prof-categoria').value = item.categoria || 'Lutas';
        this.setConquistaIconValue(item.icone || this.DEFAULT_CONQUISTA_ICON);
        document.getElementById('conquista-prof-cor').value = item.cor_hex || '#f59e0b';
        document.getElementById('conquista-prof-data').value = item.data_conquista || new Date().toISOString().split('T')[0];

        const sub = document.getElementById('conquista-prof-aluno-sub');
        if (sub) sub.textContent = `Editando conquista de ${nomeFmt}`;

        this.setConquistaModalMode('edit_award');
        UI.openModal('modal-conquista-professor');
    },

    startNewCustomConquistaModelo() {
        document.getElementById('conquista-prof-modelo-edit-id').value = '';
        document.getElementById('conquista-prof-edit-id').value = '';
        document.getElementById('conquista-prof-preset-code').value = '';
        document.getElementById('conquista-prof-titulo').value = '';
        document.getElementById('conquista-prof-descricao').value = '';
        document.getElementById('conquista-prof-categoria').value = 'Lutas';
        this.setConquistaIconValue(this.DEFAULT_CONQUISTA_ICON);
        document.getElementById('conquista-prof-cor').value = '#f59e0b';
        this.setConquistaModalMode('create_model');
    },

    startEditCustomConquistaModelo(modeloId) {
        const { custom } = this.getConquistaAllPresets();
        const mod = custom.find(m => Number(m.id) === Number(modeloId));
        if (!mod) return;

        document.getElementById('conquista-prof-modelo-edit-id').value = String(mod.id);
        document.getElementById('conquista-prof-edit-id').value = '';
        document.getElementById('conquista-prof-preset-code').value = mod.codigo || '';
        document.getElementById('conquista-prof-titulo').value = mod.titulo || '';
        document.getElementById('conquista-prof-descricao').value = mod.descricao || '';
        document.getElementById('conquista-prof-categoria').value = mod.categoria || 'Lutas';
        this.setConquistaIconValue(mod.icone || this.DEFAULT_CONQUISTA_ICON);
        document.getElementById('conquista-prof-cor').value = mod.cor_hex || '#f59e0b';
        this.setConquistaModalMode('edit_model');
    },

    cancelCustomModeloMode() {
        document.getElementById('conquista-prof-modelo-edit-id').value = '';
        this.setConquistaModalMode('grant');
    },

    async deleteCustomConquistaModelo(modeloId) {
        if (!confirm('Deseja excluir este modelo personalizado de conquista? As conquistas já concedidas aos alunos não serão removidas.')) {
            return;
        }
        try {
            const res = await API.delete(`/alunos/conquistas-modelos/${modeloId}`);
            UI.showToast(res.message || 'Modelo excluído!', 'success');
            if (this.currentData && Array.isArray(this.currentData.conquistas_modelos_custom)) {
                this.currentData.conquistas_modelos_custom = this.currentData.conquistas_modelos_custom.filter(m => Number(m.id) !== Number(modeloId));
            }
            this.renderConquistaPresetsAndCustom();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao excluir modelo.', 'error');
        }
    },

    applyConquistaPreset(code) {
        const { builtin, custom } = this.getConquistaAllPresets();
        const preset = [...builtin, ...custom].find(p => p.codigo === code);
        if (!preset) return;

        document.getElementById('conquista-prof-preset-code').value = preset.codigo || '';
        document.getElementById('conquista-prof-titulo').value = preset.titulo || '';
        document.getElementById('conquista-prof-descricao').value = preset.descricao || '';
        document.getElementById('conquista-prof-categoria').value = preset.categoria || 'Lutas';
        this.setConquistaIconValue(preset.icone || this.DEFAULT_CONQUISTA_ICON);
        document.getElementById('conquista-prof-cor').value = preset.cor_hex || '#f59e0b';

        document.querySelectorAll('#conquista-prof-presets .conquista-preset-chip, #conquista-prof-custom-presets .conquista-preset-chip').forEach((chip) => {
            chip.classList.toggle('active', chip.getAttribute('data-preset-code') === code);
        });
    },

    async submitConquistaProfessor(e) {
        e.preventDefault();
        const alunoId = Number(document.getElementById('conquista-prof-aluno-id')?.value || this.currentAlunoId);
        const editAwardId = document.getElementById('conquista-prof-edit-id')?.value;
        const editModeloId = document.getElementById('conquista-prof-modelo-edit-id')?.value;
        const btn = document.getElementById('btn-salvar-conquista-prof');
        const originalText = btn ? btn.textContent : 'Salvar Conquista';
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Salvando...';
        }

        const payloadBase = {
            titulo: document.getElementById('conquista-prof-titulo')?.value || '',
            descricao: document.getElementById('conquista-prof-descricao')?.value || '',
            categoria: document.getElementById('conquista-prof-categoria')?.value || 'Lutas',
            icone: document.getElementById('conquista-prof-icone')?.value || this.DEFAULT_CONQUISTA_ICON,
            cor_hex: document.getElementById('conquista-prof-cor')?.value || '#f59e0b'
        };

        try {
            if (this.conquistaModalMode === 'create_model' || this.conquistaModalMode === 'edit_model') {
                const res = editModeloId
                    ? await API.put(`/alunos/conquistas-modelos/${editModeloId}`, payloadBase)
                    : await API.post('/alunos/conquistas-modelos', payloadBase);

                if (this.currentData) {
                    const list = Array.isArray(this.currentData.conquistas_modelos_custom)
                        ? this.currentData.conquistas_modelos_custom
                        : [];
                    if (editModeloId) {
                        this.currentData.conquistas_modelos_custom = list.map(m => Number(m.id) === Number(editModeloId) ? res.data : m);
                    } else if (res.data) {
                        this.currentData.conquistas_modelos_custom = [res.data, ...list];
                    }
                }
                UI.showToast(res.message || 'Modelo salvo com sucesso!', 'success');
                this.renderConquistaPresetsAndCustom();
                this.setConquistaModalMode('grant');
                if (res.data) this.applyConquistaPreset(res.data.codigo);
                return;
            }

            const awardPayload = {
                ...payloadBase,
                codigo_preset: document.getElementById('conquista-prof-preset-code')?.value || null,
                data_conquista: document.getElementById('conquista-prof-data')?.value || '',
                salvar_modelo: Boolean(document.getElementById('conquista-prof-salvar-modelo')?.checked)
            };

            const res = editAwardId
                ? await API.put(`/alunos/${alunoId}/conquistas-professor/${editAwardId}`, awardPayload)
                : await API.post(`/alunos/${alunoId}/conquistas-professor`, awardPayload);

            UI.closeModal('modal-conquista-professor');
            UI.showToast(res.message || 'Conquista salva!', 'success');
            await this.openDossier(alunoId);
            this.switchTab('desempenho');
        } catch (err) {
            UI.showToast(err.message || 'Erro ao salvar conquista.', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = originalText;
            }
        }
    },

    async deleteConquistaProfessor(conquistaId) {
        if (!confirm('Deseja remover esta conquista de luta do perfil do atleta?')) {
            return;
        }
        try {
            const res = await API.delete(`/alunos/${this.currentAlunoId}/conquistas-professor/${conquistaId}`);
            UI.showToast(res.message || 'Conquista removida!', 'success');
            await this.openDossier(this.currentAlunoId);
            this.switchTab('desempenho');
        } catch (err) {
            UI.showToast(err.message || 'Erro ao remover conquista.', 'error');
        }
    },

    getLocalTodayIso() {
        const now = new Date();
        const y = now.getFullYear();
        const m = String(now.getMonth() + 1).padStart(2, '0');
        const d = String(now.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    },

    initPresencasCalendar(data) {
        const todayIso = this.getLocalTodayIso();
        const [yStr, mStr] = todayIso.split('-');
        const rawCad = data?.aluno?.created_at ? String(data.aluno.created_at).slice(0, 10) : '';
        this.presencaCalState = {
            year: parseInt(yStr, 10),
            month: parseInt(mStr, 10),
            selectedDate: todayIso,
            cache: {},
            todayIso,
            dataCadastro: /^\d{4}-\d{2}-\d{2}$/.test(rawCad) ? rawCad : ''
        };
    },

    buildLocalCalendarForMonth(year, month) {
        const checkinsAll = Array.isArray(this.currentData?.checkins) ? this.currentData.checkins : [];
        const prefix = `${year}-${String(month).padStart(2, '0')}`;
        const monthCheckins = checkinsAll.filter((c) => {
            const dLocal = c.data_local || (typeof c.data_hora_checkin === 'string' ? c.data_hora_checkin.slice(0, 10) : '');
            return dLocal.startsWith(prefix);
        });

        const byDate = new Map();
        monthCheckins.forEach((chk) => {
            const dIso = chk.data_local || (typeof chk.data_hora_checkin === 'string' ? chk.data_hora_checkin.slice(0, 10) : '');
            if (!dIso) return;
            if (!byDate.has(dIso)) byDate.set(dIso, []);
            byDate.get(dIso).push({
                id: Number(chk.id) || null,
                hora: chk.hora_local || (typeof chk.data_hora_checkin === 'string' && chk.data_hora_checkin.length >= 16
                    ? chk.data_hora_checkin.slice(11, 16)
                    : ''),
                modalidade_nome: chk.modalidade_nome || '',
                turma_nome: chk.turma_nome || 'Treino Livre',
                metodo: chk.metodo || '',
                status: chk.status || 'aprovado'
            });
        });

        const todayIso = this.presencaCalState.todayIso || this.getLocalTodayIso();
        const cadastroIso = this.presencaCalState.dataCadastro || '';
        const primeiroDiaSemana = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
        const totalDias = new Date(Date.UTC(year, month, 0)).getUTCDate();
        const dias = [];
        const totais = { presentes: 0, ausentes: 0, bloqueados: 0, futuros: 0, descanso: 0, taxa_frequencia: 0 };

        for (let day = 1; day <= totalDias; day++) {
            const dateIso = `${prefix}-${String(day).padStart(2, '0')}`;
            const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
            const dayCheckins = byDate.get(dateIso) || [];
            const hasApproved = dayCheckins.some(c => c.status === 'aprovado');
            const hasBlocked = dayCheckins.length > 0 && !hasApproved;

            let estado = 'ausente';
            if (hasApproved) {
                estado = 'presente';
                totais.presentes++;
            } else if (hasBlocked) {
                estado = 'bloqueado';
                totais.bloqueados++;
            } else if (dateIso > todayIso) {
                estado = 'futuro';
                totais.futuros++;
            } else if (cadastroIso && dateIso < cadastroIso) {
                estado = 'antes_cadastro';
            } else if (weekday === 0) {
                estado = 'descanso';
                totais.descanso++;
            } else {
                estado = 'ausente';
                totais.ausentes++;
            }

            dias.push({
                dia: day,
                data: dateIso,
                dia_semana: weekday,
                hoje: dateIso === todayIso,
                estado,
                checkins: dayCheckins
            });
        }

        const baseTaxa = totais.presentes + totais.ausentes;
        totais.taxa_frequencia = baseTaxa > 0 ? Math.round((totais.presentes / baseTaxa) * 100) : 0;

        return {
            calendario: { ano: year, mes: month, primeiro_dia_semana: primeiroDiaSemana, total_dias: totalDias, dias, totais },
            checkins: monthCheckins
        };
    },

    async loadPresencasCalendarMonth(year, month) {
        const key = `${year}-${String(month).padStart(2, '0')}`;
        if (!this.currentAlunoId) return;

        try {
            const res = await API.get(`/checkins/aluno/${this.currentAlunoId}/calendario?ano=${year}&mes=${month}`);
            if (res && res.data && res.data.calendario) {
                this.presencaCalState.cache[key] = {
                    calendario: res.data.calendario,
                    checkins: res.data.checkins || []
                };
                if (res.data.hoje) this.presencaCalState.todayIso = res.data.hoje;
                if (res.data.data_cadastro) this.presencaCalState.dataCadastro = res.data.data_cadastro;
            }
        } catch (err) {
            console.warn('Falha ao buscar calendário mensal no servidor, usando fallback local:', err.message);
        }
        this.renderPresencasTab(Number(this.currentAlunoId));
    },

    changePresencasCalendarMonth(delta) {
        let { year, month } = this.presencaCalState;
        month += delta;
        if (month < 1) {
            month = 12;
            year -= 1;
        } else if (month > 12) {
            month = 1;
            year += 1;
        }
        this.presencaCalState.year = year;
        this.presencaCalState.month = month;
        const prefix = `${year}-${String(month).padStart(2, '0')}`;
        const todayIso = this.presencaCalState.todayIso || this.getLocalTodayIso();
        this.presencaCalState.selectedDate = todayIso.startsWith(prefix) ? todayIso : `${prefix}-01`;
        this.loadPresencasCalendarMonth(year, month);
    },

    goToPresencasCalendarToday() {
        const todayIso = this.presencaCalState.todayIso || this.getLocalTodayIso();
        const [yStr, mStr] = todayIso.split('-');
        this.presencaCalState.year = parseInt(yStr, 10);
        this.presencaCalState.month = parseInt(mStr, 10);
        this.presencaCalState.selectedDate = todayIso;
        this.loadPresencasCalendarMonth(this.presencaCalState.year, this.presencaCalState.month);
    },

    setPresencasCalendarMonth(ymStr) {
        if (!ymStr || !/^\d{4}-\d{2}$/.test(ymStr)) return;
        const [yStr, mStr] = ymStr.split('-');
        const year = parseInt(yStr, 10);
        const month = parseInt(mStr, 10);
        if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return;
        this.presencaCalState.year = year;
        this.presencaCalState.month = month;
        const todayIso = this.presencaCalState.todayIso || this.getLocalTodayIso();
        const prefix = `${year}-${String(month).padStart(2, '0')}`;
        this.presencaCalState.selectedDate = todayIso.startsWith(prefix) ? todayIso : `${prefix}-01`;
        this.loadPresencasCalendarMonth(year, month);
    },

    selectPresencasCalendarDay(isoDate) {
        this.presencaCalState.selectedDate = isoDate;
        this.renderPresencasTab(Number(this.currentAlunoId));
    },

    clearCalendarLongPress() {
        if (this._calLongPressTimer) {
            clearTimeout(this._calLongPressTimer);
            this._calLongPressTimer = null;
        }
        this._calPressStartPos = null;
        document.querySelectorAll('#dossier-tab-presencas .dossie-cal-day.is-pressing').forEach(el => {
            el.classList.remove('is-pressing');
        });
    },

    bindPresencasCalendarEvents() {
        const tabEl = document.getElementById('dossier-tab-presencas');
        if (tabEl) {
            tabEl.addEventListener('pointerdown', (e) => {
                if (e.pointerType === 'mouse' && e.button !== 0) return;
                const dayBtn = e.target.closest('.dossie-cal-day[data-cal-date]');
                if (!dayBtn) return;

                const isoDate = dayBtn.getAttribute('data-cal-date');
                const estado = dayBtn.getAttribute('data-cal-estado');
                if (!isoDate || estado === 'futuro') return;

                this.clearCalendarLongPress();
                this._calLongPressTriggered = false;
                this._calPressStartPos = { x: e.clientX, y: e.clientY };
                dayBtn.classList.add('is-pressing');

                this._calLongPressTimer = setTimeout(() => {
                    this._calLongPressTriggered = true;
                    this.clearCalendarLongPress();
                    if (navigator && typeof navigator.vibrate === 'function') {
                        try { navigator.vibrate(25); } catch { /* ignore */ }
                    }
                    this.presencaCalState.selectedDate = isoDate;
                    this.renderPresencasTab(Number(this.currentAlunoId));
                    this.openModalCheckinRetroativo(isoDate);
                }, 500);
            });

            tabEl.addEventListener('pointermove', (e) => {
                if (!this._calLongPressTimer || !this._calPressStartPos) return;
                const dx = Math.abs(e.clientX - this._calPressStartPos.x);
                const dy = Math.abs(e.clientY - this._calPressStartPos.y);
                if (dx > 10 || dy > 10) {
                    this.clearCalendarLongPress();
                }
            });

            ['pointerup', 'pointercancel', 'pointerleave'].forEach(evtName => {
                tabEl.addEventListener(evtName, () => {
                    this.clearCalendarLongPress();
                });
            });

            tabEl.addEventListener('contextmenu', (e) => {
                const dayBtn = e.target.closest('.dossie-cal-day[data-cal-date]');
                if (!dayBtn) return;
                e.preventDefault();
                const isoDate = dayBtn.getAttribute('data-cal-date');
                const estado = dayBtn.getAttribute('data-cal-estado');
                if (isoDate && estado !== 'futuro' && e.pointerType !== 'touch') {
                    this.clearCalendarLongPress();
                    this.presencaCalState.selectedDate = isoDate;
                    this.renderPresencasTab(Number(this.currentAlunoId));
                    this.openModalCheckinRetroativo(isoDate);
                }
            });

            tabEl.addEventListener('click', (e) => {
                const inlineBtn = e.target.closest('.dossie-cal-register-inline-btn[data-cal-date]');
                if (inlineBtn) {
                    const isoDate = inlineBtn.getAttribute('data-cal-date');
                    if (isoDate) {
                        this.openModalCheckinRetroativo(isoDate);
                    }
                    return;
                }

                const dayBtn = e.target.closest('.dossie-cal-day[data-cal-date]');
                if (!dayBtn) return;

                if (this._calLongPressTriggered) {
                    this._calLongPressTriggered = false;
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }

                const isoDate = dayBtn.getAttribute('data-cal-date');
                if (isoDate) {
                    this.selectPresencasCalendarDay(isoDate);
                }
            });
        }

        const formRetro = document.getElementById('form-checkin-retroativo');
        if (formRetro) {
            formRetro.addEventListener('submit', (e) => this.submitCheckinRetroativo(e));
        }

        const existingBox = document.getElementById('retro-checkin-existentes');
        if (existingBox) {
            existingBox.addEventListener('click', (e) => {
                const undoBtn = e.target.closest('.retro-undo-checkin-btn[data-checkin-id]');
                if (!undoBtn) return;
                const checkinId = Number(undoBtn.getAttribute('data-checkin-id'));
                const isoDate = document.getElementById('retro-checkin-data')?.value || '';
                if (Number.isInteger(checkinId) && checkinId > 0) {
                    this.undoRetroactiveCheckin(checkinId, isoDate, undoBtn);
                }
            });
        }
    },

    getBahiaCurrentHm() {
        try {
            const parts = new Intl.DateTimeFormat('en-GB', {
                timeZone: 'America/Bahia',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false
            }).formatToParts(new Date());
            const hh = parts.find(p => p.type === 'hour')?.value || '08';
            const mi = parts.find(p => p.type === 'minute')?.value || '00';
            return `${hh}:${mi}`;
        } catch {
            const now = new Date();
            return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        }
    },

    getSuggestedCheckinHmForStudent() {
        const checkins = Array.isArray(this.currentData?.checkins) ? this.currentData.checkins : [];
        const lastApproved = checkins.find(c => c && c.status === 'aprovado');
        if (lastApproved) {
            const hm = lastApproved.hora_local || (typeof lastApproved.data_hora_checkin === 'string' && lastApproved.data_hora_checkin.length >= 16
                ? lastApproved.data_hora_checkin.slice(11, 16)
                : '');
            if (/^\d{2}:\d{2}$/.test(hm)) return hm;
        }
        return this.getBahiaCurrentHm();
    },

    async ensureModalidadesAndTurmasCache() {
        const promises = [];
        if (!Array.isArray(this.modalidadesCache) || this.modalidadesCache.length === 0) {
            promises.push(
                API.get('/modalidades')
                    .then(res => { this.modalidadesCache = Array.isArray(res?.data) ? res.data : []; })
                    .catch(() => { this.modalidadesCache = []; })
            );
        }
        if (!Array.isArray(this.turmasCache) || this.turmasCache.length === 0) {
            promises.push(
                API.get('/checkins/turmas')
                    .then(res => { this.turmasCache = Array.isArray(res?.data) ? res.data : []; })
                    .catch(() => { this.turmasCache = []; })
            );
        }
        if (promises.length > 0) {
            await Promise.all(promises);
        }
    },

    renderRetroExistingList(isoDate) {
        const box = document.getElementById('retro-checkin-existentes');
        if (!box) return;
        const { year, month } = this.presencaCalState;
        const key = `${year}-${String(month).padStart(2, '0')}`;
        const monthPayload = this.presencaCalState.cache[key] || this.buildLocalCalendarForMonth(year, month);
        const dayObj = (monthPayload?.calendario?.dias || []).find(d => d.data === isoDate);
        const dayCheckins = Array.isArray(dayObj?.checkins) ? dayObj.checkins : [];

        if (dayCheckins.length === 0) {
            box.innerHTML = '';
            box.hidden = true;
            return;
        }

        box.innerHTML = `
            <div class="retro-checkin-existing-title">Presenças já registradas nesta data (${dayCheckins.length})</div>
            ${dayCheckins.map(c => `
                <div class="retro-checkin-existing-item">
                    <span>
                        <strong>${UI.escapeHtml(c.hora || '--:--')}</strong> • ${UI.escapeHtml(c.modalidade_nome || 'Treino')}
                        ${c.turma_nome ? ` (${UI.escapeHtml(c.turma_nome)})` : ''}
                    </span>
                    ${c.id ? `
                        <button type="button" class="retro-undo-checkin-btn" data-checkin-id="${Number(c.id)}">
                            Desfazer
                        </button>
                    ` : ''}
                </div>
            `).join('')}
        `;
        box.hidden = false;
    },

    async openModalCheckinRetroativo(isoDate) {
        const safeAlunoId = Number(this.currentAlunoId || this.currentData?.aluno?.id);
        if (!Number.isInteger(safeAlunoId) || safeAlunoId <= 0) return;

        const todayIso = this.presencaCalState.todayIso || this.getLocalTodayIso();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || ''))) return;
        if (isoDate > todayIso) {
            UI.showToast('Não é possível registrar presença em uma data futura.', 'warning');
            return;
        }

        const alunoNome = this.currentData?.aluno?.nome_completo || 'Aluno';
        const formattedNome = window.AlunosModule?.formatNomeDisplay
            ? AlunosModule.formatNomeDisplay(alunoNome)
            : alunoNome;

        let dateLabelLong = UI.formatDate(isoDate);
        try {
            dateLabelLong = new Date(`${isoDate}T12:00:00Z`).toLocaleDateString('pt-BR', {
                timeZone: 'America/Bahia',
                weekday: 'long',
                day: '2-digit',
                month: '2-digit',
                year: 'numeric'
            });
        } catch {
            // mantém fallback UI.formatDate
        }

        document.getElementById('retro-checkin-aluno-id').value = String(safeAlunoId);
        document.getElementById('retro-checkin-data').value = isoDate;
        document.getElementById('retro-checkin-hora').value = this.getSuggestedCheckinHmForStudent();

        const resumoEl = document.getElementById('retro-checkin-resumo');
        if (resumoEl) {
            resumoEl.innerHTML = `
                <strong>${UI.escapeHtml(formattedNome)}</strong>
                <span>${UI.escapeHtml(dateLabelLong)}</span>
            `;
        }

        this.renderRetroExistingList(isoDate);
        UI.openModal('modal-checkin-retroativo');

        await this.ensureModalidadesAndTurmasCache();

        const modSelect = document.getElementById('retro-checkin-modalidade');
        if (modSelect) {
            const firstGradModId = this.currentData?.graduacoes?.[0]?.modalidade_id || '';
            modSelect.innerHTML = `<option value="">Automática (modalidade principal do aluno)</option>` +
                (this.modalidadesCache || [])
                    .filter(m => m.ativo !== 0 && m.ativo !== false)
                    .map(m => `<option value="${Number(m.id)}">${UI.escapeHtml(m.nome)}</option>`)
                    .join('');
            if (firstGradModId) {
                modSelect.value = String(firstGradModId);
            }
        }

        const turmaSelect = document.getElementById('retro-checkin-turma');
        if (turmaSelect) {
            turmaSelect.innerHTML = `<option value="">Treino Livre / Sem turma específica</option>` +
                (this.turmasCache || []).map(t => {
                    const horario = t.horario_inicio_hm ? ` (${t.horario_inicio_hm})` : '';
                    return `<option value="${Number(t.id)}">${UI.escapeHtml(t.nome)}${UI.escapeHtml(horario)} — ${UI.escapeHtml(t.modalidade_nome || '')}</option>`;
                }).join('');
        }
    },

    async submitCheckinRetroativo(e) {
        e.preventDefault();
        const alunoId = Number(document.getElementById('retro-checkin-aluno-id')?.value);
        const dataCheckin = document.getElementById('retro-checkin-data')?.value || '';
        const horaCheckin = document.getElementById('retro-checkin-hora')?.value || '';
        const modalidadeIdRaw = document.getElementById('retro-checkin-modalidade')?.value || '';
        const turmaIdRaw = document.getElementById('retro-checkin-turma')?.value || '';

        if (!Number.isInteger(alunoId) || alunoId <= 0 || !dataCheckin || !horaCheckin) {
            UI.showToast('Informe data e horário válidos para registrar a presença.', 'warning');
            return;
        }

        const btn = document.getElementById('btn-submit-retro-checkin');
        const originalText = btn ? btn.textContent : 'Registrar Presença';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<div class="spinner"></div> Registrando...`;
        }

        try {
            const res = await API.post('/checkins', {
                aluno_id: alunoId,
                data_checkin: dataCheckin,
                hora_checkin: horaCheckin,
                modalidade_id: modalidadeIdRaw ? Number(modalidadeIdRaw) : undefined,
                turma_id: turmaIdRaw ? Number(turmaIdRaw) : undefined,
                metodo: 'manual_professor'
            });

            UI.showToast(res.message || 'Presença registrada com sucesso!', res.status === 'bloqueado' ? 'warning' : 'success');
            UI.closeModal('modal-checkin-retroativo');

            if (res.checkin && this.currentData) {
                if (!Array.isArray(this.currentData.checkins)) this.currentData.checkins = [];
                this.currentData.checkins.unshift({
                    id: res.checkin.id,
                    data_hora_checkin: res.checkin.data_hora_checkin,
                    data_local: res.checkin.data_local || dataCheckin,
                    hora_local: res.checkin.hora_checkin || horaCheckin,
                    metodo: res.checkin.metodo || 'manual_professor',
                    status: res.checkin.status || res.status || 'aprovado',
                    modalidade_nome: res.checkin.modalidade_nome || '',
                    turma_nome: res.checkin.turma_nome || null
                });
            }

            const [yStr, mStr] = dataCheckin.split('-');
            const calYear = parseInt(yStr, 10);
            const calMonth = parseInt(mStr, 10);
            const key = `${calYear}-${String(calMonth).padStart(2, '0')}`;
            delete this.presencaCalState.cache[key];
            this.presencaCalState.year = calYear;
            this.presencaCalState.month = calMonth;
            this.presencaCalState.selectedDate = dataCheckin;
            await this.loadPresencasCalendarMonth(calYear, calMonth);

            if (window.AlunosModule && typeof AlunosModule.loadAlunos === 'function') {
                AlunosModule.loadAlunos();
            }
            if (window.CheckinsModule && typeof CheckinsModule.loadSmartBoard === 'function') {
                CheckinsModule.loadSmartBoard();
            }
        } catch (err) {
            UI.showToast(err.message || 'Erro ao registrar presença na data.', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = originalText;
            }
        }
    },

    async undoRetroactiveCheckin(checkinId, isoDate, btnEl) {
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.textContent = 'Desfazendo...';
        }
        try {
            const res = await API.delete(`/checkins/${checkinId}`);
            UI.showToast(res.message || 'Presença removida com sucesso.', 'success');

            if (this.currentData && Array.isArray(this.currentData.checkins)) {
                this.currentData.checkins = this.currentData.checkins.filter(c => Number(c.id) !== checkinId);
            }

            const targetDate = isoDate || this.presencaCalState.selectedDate || this.getLocalTodayIso();
            const [yStr, mStr] = targetDate.split('-');
            const calYear = parseInt(yStr, 10);
            const calMonth = parseInt(mStr, 10);
            const key = `${calYear}-${String(calMonth).padStart(2, '0')}`;
            delete this.presencaCalState.cache[key];
            await this.loadPresencasCalendarMonth(calYear, calMonth);
            this.renderRetroExistingList(targetDate);

            if (window.AlunosModule && typeof AlunosModule.loadAlunos === 'function') {
                AlunosModule.loadAlunos();
            }
            if (window.CheckinsModule && typeof CheckinsModule.loadSmartBoard === 'function') {
                CheckinsModule.loadSmartBoard();
            }
        } catch (err) {
            UI.showToast(err.message || 'Erro ao desfazer presença.', 'error');
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.textContent = 'Desfazer';
            }
        }
    },

    renderPresencasTab(safeAlunoId) {
        const tabEl = document.getElementById('dossier-tab-presencas');
        if (!tabEl) return;

        const { year, month } = this.presencaCalState;
        const key = `${year}-${String(month).padStart(2, '0')}`;
        const monthPayload = this.presencaCalState.cache[key] || this.buildLocalCalendarForMonth(year, month);
        const cal = monthPayload.calendario;
        const monthCheckins = monthPayload.checkins || [];

        const monthNames = [
            'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
            'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
        ];
        const monthTitle = `${monthNames[(month - 1) % 12]} de ${year}`;

        const todayRefIso = this.presencaCalState.todayIso || this.getLocalTodayIso();
        const [refYear, refMonth] = todayRefIso.split('-').map(n => parseInt(n, 10));
        const periodOptions = [];
        const seenYm = new Set();
        for (let offset = 0; offset < 12; offset += 1) {
            let optY = refYear;
            let optM = refMonth - offset;
            while (optM < 1) {
                optM += 12;
                optY -= 1;
            }
            const optKey = `${optY}-${String(optM).padStart(2, '0')}`;
            seenYm.add(optKey);
            periodOptions.push({ key: optKey, label: `${monthNames[(optM - 1) % 12]} de ${optY}` });
        }
        if (!seenYm.has(key)) {
            periodOptions.unshift({ key, label: monthTitle });
        }
        const periodOptionsHtml = periodOptions.map(opt => (
            `<option value="${UI.escapeHtml(opt.key)}" ${opt.key === key ? 'selected' : ''}>${UI.escapeHtml(opt.label)}</option>`
        )).join('');

        const blanksHtml = Array.from({ length: cal.primeiro_dia_semana || 0 }, () => `<div class="dossie-cal-empty"></div>`).join('');
        const daysHtml = (cal.dias || []).map((d) => {
            const isSelected = d.data === this.presencaCalState.selectedDate;
            const classes = [
                'dossie-cal-day',
                d.estado,
                d.hoje ? 'hoje' : '',
                isSelected ? 'selected' : ''
            ].filter(Boolean).join(' ');
            const statusText = d.estado === 'presente'
                ? 'Compareceu'
                : d.estado === 'bloqueado'
                    ? 'Check-in bloqueado'
                    : d.estado === 'descanso'
                        ? 'Domingo (Sem aula)'
                        : d.estado === 'futuro'
                            ? 'Dia futuro'
                            : d.estado === 'antes_cadastro'
                                ? 'Anterior ao cadastro'
                                : 'Não apareceu';
            const dotLabel = d.estado === 'presente' ? '✓' : (d.estado === 'ausente' ? '×' : (d.estado === 'bloqueado' ? '!' : ''));
            const holdHint = d.estado !== 'futuro' ? ' • Segure para registrar presença' : '';

            return `
                <button type="button" class="${classes}" data-cal-date="${UI.escapeHtml(d.data)}" data-cal-estado="${UI.escapeHtml(d.estado)}" title="${UI.escapeHtml(`${UI.formatDate(d.data)} • ${statusText}${holdHint}`)}">
                    <span class="dossie-cal-day-num">${Number(d.dia)}</span>
                    ${dotLabel ? `<span class="dossie-cal-day-mark">${dotLabel}</span>` : ''}
                </button>
            `;
        }).join('');

        const selectedObj = (cal.dias || []).find(d => d.data === this.presencaCalState.selectedDate) || null;
        let detailHtml = '';
        if (selectedObj) {
            const formattedSelDate = UI.formatDate(selectedObj.data);
            const canRegisterOnDate = selectedObj.estado !== 'futuro';
            const registerInlineBtnHtml = canRegisterOnDate ? `
                <button type="button" class="dossie-cal-register-inline-btn" data-cal-date="${UI.escapeHtml(selectedObj.data)}">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M5 12h14" />
                        <path d="M12 5v14" />
                    </svg>
                    <span>Registrar nesta data</span>
                </button>
            ` : '';

            if (selectedObj.estado === 'presente' || selectedObj.estado === 'bloqueado') {
                const itemsStr = (selectedObj.checkins || []).map((c) => `
                    <span class="dossie-cal-detail-chip ${c.status === 'aprovado' ? 'ok' : 'blocked'}">
                        🕒 ${UI.escapeHtml(c.hora || '--:--')} • ${UI.escapeHtml(c.modalidade_nome || 'Treino')} (${UI.escapeHtml(c.status)})
                    </span>
                `).join('');
                detailHtml = `
                    <div class="dossie-cal-detail presente">
                        <div class="dossie-cal-detail-head">
                            <strong>${selectedObj.estado === 'presente' ? '✅ Compareceu' : '⚠️ Tentativa Bloqueada'} em ${UI.escapeHtml(formattedSelDate)}</strong>
                            ${registerInlineBtnHtml}
                        </div>
                        <div class="dossie-cal-detail-chips">${itemsStr}</div>
                    </div>
                `;
            } else if (selectedObj.estado === 'ausente') {
                detailHtml = `
                    <div class="dossie-cal-detail ausente">
                        <div class="dossie-cal-detail-head">
                            <strong>❌ Não compareceu em ${UI.escapeHtml(formattedSelDate)}</strong>
                            ${registerInlineBtnHtml}
                        </div>
                        <span>Nenhum check-in registrado nesta data. Segure a data no calendário para registrar presença retroativa.</span>
                    </div>
                `;
            } else {
                const reasonLabel = selectedObj.estado === 'descanso'
                    ? 'Domingo — dia de descanso sem chamada.'
                    : selectedObj.estado === 'futuro'
                        ? 'Data futura — aguardando treino.'
                        : 'Data anterior ao cadastro do atleta na academia.';
                detailHtml = `
                    <div class="dossie-cal-detail neutro">
                        <div class="dossie-cal-detail-head">
                            <strong>📅 ${UI.escapeHtml(formattedSelDate)}</strong>
                            ${registerInlineBtnHtml}
                        </div>
                        <span>${UI.escapeHtml(reasonLabel)}</span>
                    </div>
                `;
            }
        }

        const listForTable = monthCheckins.length > 0 ? monthCheckins : (Array.isArray(this.currentData?.checkins) ? this.currentData.checkins.slice(0, 15) : []);
        const chkHtml = listForTable.length === 0 ? `
            <div style="text-align: center; padding: 28px; color: var(--text-muted);">Nenhum check-in registrado neste mês.</div>
        ` : `
            <div class="table-responsive dossier-desktop-table">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th>Data e Horário</th>
                            <th>Modalidade</th>
                            <th>Turma</th>
                            <th>Método</th>
                            <th>Status</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${listForTable.map(c => `
                            <tr>
                                <td style="font-family: var(--font-mono);">${UI.formatDateTime(c.data_hora_checkin)}</td>
                                <td><strong style="color: var(--primary-light);">${UI.escapeHtml(c.modalidade_nome)}</strong></td>
                                <td>${UI.escapeHtml(c.turma_nome || 'Treino Livre')}</td>
                                <td style="text-transform: capitalize; font-size: 12px;">${UI.escapeHtml((c.metodo || '').replace('_', ' '))}</td>
                                <td><span class="badge-status ${c.status === 'aprovado' ? 'ativo' : 'bloqueado'}">${UI.escapeHtml(c.status)}</span></td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
            <div class="dossier-mobile-list">
                ${listForTable.map(c => `
                    <div class="dossier-mobile-card">
                        <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
                            <span style="font-family: var(--font-mono); font-size: 12.5px; color: #ffffff; font-weight: 700;">${UI.formatDateTime(c.data_hora_checkin)}</span>
                            <span class="badge-status ${c.status === 'aprovado' ? 'ativo' : 'bloqueado'}">${UI.escapeHtml(c.status)}</span>
                        </div>
                        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 12.5px;">
                            <strong style="color: var(--primary-light);">${UI.escapeHtml(c.modalidade_nome || 'Modalidade')}</strong>
                            <span style="color: var(--text-muted);">${UI.escapeHtml(c.turma_nome || 'Treino Livre')}</span>
                        </div>
                        <div style="font-size: 11.5px; color: var(--text-muted); text-transform: capitalize;">
                            Método: ${UI.escapeHtml((c.metodo || '').replace('_', ' '))}
                        </div>
                    </div>
                `).join('')}
            </div>
        `;

        tabEl.innerHTML = `
            <div class="dossie-period-bar">
                <div class="dossie-period-controls">
                    <button type="button" class="btn btn-secondary btn-sm" onclick="AlunoDetalhesModule.changePresencasCalendarMonth(-1)" title="Mês anterior" aria-label="Mês anterior">‹</button>
                    <select id="dossie-cal-month-select" class="dossie-period-select" onchange="AlunoDetalhesModule.setPresencasCalendarMonth(this.value)" aria-label="Selecionar mês de presenças">
                        ${periodOptionsHtml}
                    </select>
                    <button type="button" class="btn btn-secondary btn-sm" onclick="AlunoDetalhesModule.changePresencasCalendarMonth(1)" title="Próximo mês" aria-label="Próximo mês">›</button>
                    <button type="button" class="btn btn-secondary btn-sm" onclick="AlunoDetalhesModule.goToPresencasCalendarToday()">Hoje</button>
                </div>
                <button type="button" class="btn btn-primary btn-sm" onclick="CheckinsModule.quickCheckin(${safeAlunoId})">+ Check-in</button>
            </div>

            <div class="dossie-cal-kpis" style="margin-bottom: 12px;">
                <div class="dossie-cal-kpi ok">
                    <span class="kpi-label">Dias Presentes</span>
                    <strong class="kpi-val">${Number(cal.totais.presentes || 0)}</strong>
                </div>
                <div class="dossie-cal-kpi miss">
                    <span class="kpi-label">Dias sem Presença</span>
                    <strong class="kpi-val">${Number(cal.totais.ausentes || 0)}</strong>
                </div>
                <div class="dossie-cal-kpi rate">
                    <span class="kpi-label">Assiduidade (Seg–Sáb)</span>
                    <strong class="kpi-val">${Number(cal.totais.taxa_frequencia || 0)}%</strong>
                </div>
            </div>

            <details class="dossier-collapsible" open>
                <summary class="dossier-collapsible-summary">
                    <span class="dossier-collapsible-title">📅 Calendário Mensal • ${UI.escapeHtml(monthTitle)}</span>
                    <span class="dossier-collapsible-right">
                        <span class="dossier-collapsible-pill">${Number(cal.totais.presentes || 0)} presença(s)</span>
                        <span class="dossier-collapsible-chevron" aria-hidden="true">▾</span>
                    </span>
                </summary>
                <div class="dossier-collapsible-body">
                    <div class="dossie-cal-card" style="padding: 12px; border: none; background: transparent;">
                        <div style="font-size: 11.5px; color: var(--text-muted); margin-bottom: 10px;">
                            Clique na data para consultar • Segure o clique para registrar presença retroativa
                        </div>
                        <div class="dossie-cal-weekdays">
                            <span>Dom</span><span>Seg</span><span>Ter</span><span>Qua</span><span>Qui</span><span>Sex</span><span>Sáb</span>
                        </div>
                        <div class="dossie-cal-grid">
                            ${blanksHtml}
                            ${daysHtml}
                        </div>

                        <div class="dossie-cal-legend">
                            <span><i class="dot ok"></i> Apareceu</span>
                            <span><i class="dot miss"></i> Não apareceu</span>
                            <span><i class="dot blk"></i> Bloqueado</span>
                            <span><i class="dot rest"></i> Domingo / Sem aula</span>
                        </div>

                        ${detailHtml}
                    </div>
                </div>
            </details>

            <details class="dossier-collapsible"${listForTable.length === 0 ? ' open' : ''}>
                <summary class="dossier-collapsible-summary">
                    <span class="dossier-collapsible-title">Registros do Mês (${UI.escapeHtml(monthTitle)})</span>
                    <span class="dossier-collapsible-right">
                        <span class="dossier-collapsible-pill">${listForTable.length} registro(s)</span>
                        <span class="dossier-collapsible-chevron" aria-hidden="true">▾</span>
                    </span>
                </summary>
                <div class="dossier-collapsible-body">
                    <div class="table-card">${chkHtml}</div>
                </div>
            </details>
        `;
    }
};

window.AlunoDetalhesModule = AlunoDetalhesModule;
