// Módulo Inteligente de Presença / Check-ins com Grid Visual, Busca Digitável e Gestão de Turmas
const CheckinsModule = {
    turmas: [],
    professoresCache: [],
    boardData: null,
    lastHoje: '',
    searchTerm: '',
    selectedDate: '',
    armedPendingId: null,
    armedPendingTimer: null,
    armedUndoId: null,
    armedUndoTimer: null,
    inFlightStudents: new Set(),
    inFlightUndoCheckins: new Set(),
    activeSubTab: 'chamada',
    faltasData: [],
    faltasAlertaCfg: null,

    async init() {
        this.bindEvents();
        if (!API.getToken()) return;
        await Promise.all([
            this.loadTurmas(),
            this.loadSmartBoard(),
            this.loadFaltasConsecutivas({ silent: true })
        ]);
    },

    bindEvents() {
        const form = document.getElementById('form-quick-checkin');
        if (form) {
            form.addEventListener('submit', (e) => this.handleSubmitCheckin(e));
        }

        const btnCheckinTopbar = document.getElementById('btn-topbar-checkin');
        if (btnCheckinTopbar) {
            btnCheckinTopbar.addEventListener('click', () => {
                this.openCheckinModal();
            });
        }

        const searchInput = document.getElementById('checkin-search-input');
        if (searchInput) {
            searchInput.addEventListener('input', (e) => {
                this.searchTerm = String(e.target.value || '').trim().toLowerCase();
                this.renderPendingGrid();
                this.renderRegisteredGrid();
            });
        }

        const dateInput = document.getElementById('checkin-date-input');
        if (dateInput) {
            dateInput.addEventListener('change', (e) => {
                this.selectedDate = e.target.value || '';
                this.loadSmartBoard();
            });
        }

        document.getElementById('btn-refresh-smart-checkins')?.addEventListener('click', () => {
            this.loadSmartBoard();
        });

        // Submenu de Presenças: Chamada Inteligente vs Faltas em Sequência
        document.querySelectorAll('[data-checkin-tab]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const tab = btn.getAttribute('data-checkin-tab') || 'chamada';
                this.switchSubTab(tab);
            });
        });

        let faltasSearchTimer = null;
        document.getElementById('faltas-search-input')?.addEventListener('input', () => {
            clearTimeout(faltasSearchTimer);
            faltasSearchTimer = setTimeout(() => this.loadFaltasConsecutivas(), 220);
        });
        document.getElementById('faltas-status-filter')?.addEventListener('change', () => {
            this.loadFaltasConsecutivas();
        });
        document.getElementById('faltas-min-filter')?.addEventListener('change', () => {
            this.loadFaltasConsecutivas();
        });
        document.getElementById('faltas-envio-filter')?.addEventListener('change', () => {
            this.loadFaltasConsecutivas();
        });
        document.getElementById('btn-refresh-faltas')?.addEventListener('click', () => {
            this.loadFaltasConsecutivas();
        });

        const faltasTbody = document.getElementById('faltas-table-body');
        if (faltasTbody) {
            faltasTbody.addEventListener('click', (e) => {
                const msgBtn = e.target.closest('.btn-faltas-msg[data-msg-aluno-id]');
                if (msgBtn) {
                    e.stopPropagation();
                    const aid = Number(msgBtn.getAttribute('data-msg-aluno-id'));
                    if (aid) this.openModalMensagemFalta(aid);
                    return;
                }

                const row = e.target.closest('tr.faltas-row-clickable[data-aluno-id]');
                if (!row) return;
                const alunoId = Number(row.getAttribute('data-aluno-id'));
                if (alunoId && window.AlunoDetalhesModule) {
                    AlunoDetalhesModule.openDossier(alunoId);
                }
            });
        }

        // Autocomplete digitável no Modal Manual
        const alunoSearchInput = document.getElementById('checkin-aluno-search');
        const alunoListEl = document.getElementById('checkin-aluno-autocomplete');
        if (alunoSearchInput) {
            alunoSearchInput.addEventListener('input', (e) => {
                document.getElementById('checkin-aluno-id').value = '';
                this.updateManualSelectedHint('');
                this.renderAlunoAutocomplete(e.target.value);
            });
            alunoSearchInput.addEventListener('focus', (e) => {
                this.renderAlunoAutocomplete(e.target.value);
            });
        }

        if (alunoListEl) {
            alunoListEl.addEventListener('click', (e) => {
                const item = e.target.closest('.checkin-autocomplete-item[data-aluno-id]');
                if (!item) return;
                const aid = Number(item.getAttribute('data-aluno-id'));
                const nome = item.getAttribute('data-nome') || '';
                const modId = Number(item.getAttribute('data-mod-id')) || 0;
                this.selectManualAluno(aid, nome, modId);
            });
        }

        document.getElementById('btn-clear-checkin-aluno')?.addEventListener('click', () => {
            this.clearManualAluno();
            document.getElementById('checkin-aluno-search')?.focus();
        });

        document.addEventListener('click', (e) => {
            if (alunoListEl && !e.target.closest('.checkin-autocomplete-wrap')) {
                alunoListEl.style.display = 'none';
            }
        });

        // Alternância entre Turma da Grade vs Registro Avulso / Aula Particular no modal manual
        document.querySelectorAll('input[name="checkin-tipo-registro"]').forEach((radio) => {
            radio.addEventListener('change', () => this.updateManualTipoRegistroUI());
        });

        // Formulário de cadastro/edição de turmas
        document.getElementById('form-turma')?.addEventListener('submit', (e) => this.handleSubmitTurma(e));

        // Filtros do modal de exportação atualizam a prévia ao vivo
        ['export-checkin-inicio', 'export-checkin-fim', 'export-checkin-tipo', 'export-checkin-status', 'export-checkin-modalidade', 'export-checkin-turma'].forEach((elId) => {
            document.getElementById(elId)?.addEventListener('change', () => {
                this.loadExportPreview();
            });
        });

        // Duplo clique / duplo toque no grid de pendentes para confirmar presença
        const pendingGrid = document.getElementById('checkin-pending-grid');
        if (pendingGrid) {
            pendingGrid.addEventListener('click', (e) => {
                const tile = e.target.closest('.checkin-student-tile[data-aluno-id]');
                if (!tile) return;
                const alunoId = Number(tile.getAttribute('data-aluno-id'));
                if (!alunoId || this.inFlightStudents.has(alunoId)) return;

                if (this.armedPendingId === alunoId) {
                    this.clearArmedPending();
                    this.confirmQuickCheckin(alunoId);
                } else {
                    this.armPendingTile(alunoId);
                }
            });

            pendingGrid.addEventListener('dblclick', (e) => {
                const tile = e.target.closest('.checkin-student-tile[data-aluno-id]');
                if (!tile) return;
                e.preventDefault();
                const alunoId = Number(tile.getAttribute('data-aluno-id'));
                if (!alunoId || this.inFlightStudents.has(alunoId)) return;
                this.clearArmedPending();
                this.confirmQuickCheckin(alunoId);
            });
        }

        // Duplo clique / duplo toque no grid de registrados para desfazer check-in
        const registeredGrid = document.getElementById('checkin-registered-grid');
        if (registeredGrid) {
            registeredGrid.addEventListener('click', (e) => {
                const tile = e.target.closest('.checkin-student-tile.registered[data-checkin-id]');
                if (!tile) return;
                const checkinId = Number(tile.getAttribute('data-checkin-id'));
                const alunoId = Number(tile.getAttribute('data-aluno-id'));
                if (!checkinId || this.inFlightUndoCheckins.has(checkinId)) return;

                if (this.armedUndoId === checkinId) {
                    this.clearArmedUndo();
                    this.undoCheckin(checkinId, alunoId);
                } else {
                    this.armUndoTile(checkinId);
                }
            });

            registeredGrid.addEventListener('dblclick', (e) => {
                const tile = e.target.closest('.checkin-student-tile.registered[data-checkin-id]');
                if (!tile) return;
                e.preventDefault();
                const checkinId = Number(tile.getAttribute('data-checkin-id'));
                const alunoId = Number(tile.getAttribute('data-aluno-id'));
                if (!checkinId || this.inFlightUndoCheckins.has(checkinId)) return;
                this.clearArmedUndo();
                this.undoCheckin(checkinId, alunoId);
            });
        }
    },

    armPendingTile(alunoId) {
        this.clearArmedPending();
        this.armedPendingId = alunoId;
        const tile = document.querySelector(`#checkin-pending-grid .checkin-student-tile[data-aluno-id="${alunoId}"]`);
        if (tile) tile.classList.add('armed');
        this.armedPendingTimer = setTimeout(() => {
            this.clearArmedPending();
        }, 1600);
    },

    clearArmedPending() {
        if (this.armedPendingTimer) {
            clearTimeout(this.armedPendingTimer);
            this.armedPendingTimer = null;
        }
        this.armedPendingId = null;
        document.querySelectorAll('#checkin-pending-grid .checkin-student-tile.armed').forEach((el) => {
            el.classList.remove('armed');
        });
    },

    armUndoTile(checkinId) {
        this.clearArmedUndo();
        this.armedUndoId = checkinId;
        const tile = document.querySelector(`#checkin-registered-grid .checkin-student-tile[data-checkin-id="${checkinId}"]`);
        if (tile) tile.classList.add('armed-undo');
        this.armedUndoTimer = setTimeout(() => {
            this.clearArmedUndo();
        }, 1800);
    },

    clearArmedUndo() {
        if (this.armedUndoTimer) {
            clearTimeout(this.armedUndoTimer);
            this.armedUndoTimer = null;
        }
        this.armedUndoId = null;
        document.querySelectorAll('#checkin-registered-grid .checkin-student-tile.armed-undo').forEach((el) => {
            el.classList.remove('armed-undo');
        });
    },

    async loadTurmas() {
        try {
            const res = await API.get('/checkins/turmas');
            this.turmas = res.data || [];

            const selectTurma = document.getElementById('checkin-turma-id');
            if (selectTurma) {
                const currentVal = selectTurma.value;
                selectTurma.innerHTML = this.turmas.length > 0
                    ? '<option value="">Selecione a turma / horário...</option>'
                    : '<option value="">Nenhuma turma cadastrada (use Registro Avulso)</option>';
                this.turmas.forEach(t => {
                    const ini = t.horario_inicio_hm || String(t.horario_inicio || '').slice(0, 5);
                    const fim = t.horario_fim_hm || String(t.horario_fim || '').slice(0, 5);
                    const horaLabel = fim ? `${ini}–${fim}` : ini;
                    selectTurma.innerHTML += `<option value="${Number(t.id)}" data-mod="${Number(t.modalidade_id)}">${UI.escapeHtml(t.nome)} (${UI.escapeHtml(t.dias_semana)} ${UI.escapeHtml(horaLabel)})</option>`;
                });
                if (currentVal) selectTurma.value = currentVal;
            }
        } catch (err) {
            console.error('Erro ao listar turmas:', err);
        }
    },

    // Mantém assinatura retrocompatível chamada pelo app.js ao navegar para view-checkins
    async loadRecentes() {
        return this.loadSmartBoard();
    },

    async loadSmartBoard() {
        const pendingGrid = document.getElementById('checkin-pending-grid');
        if (!pendingGrid) return;

        try {
            const params = new URLSearchParams();
            // Detecta automaticamente a virada do dia se a aba ficou aberta na data anterior
            if (this.selectedDate && (!this.lastHoje || this.selectedDate !== this.lastHoje)) {
                params.set('data', this.selectedDate);
            }

            const qs = params.toString();
            const res = await API.get(`/checkins/painel-inteligente${qs ? `?${qs}` : ''}`);
            const payload = res.data || null;

            // Se estava acompanhando o "hoje" e virou o dia no servidor, avança automaticamente para o novo hoje
            if (payload?.hoje) {
                if (!this.selectedDate || (this.lastHoje && this.selectedDate === this.lastHoje && payload.hoje !== this.lastHoje)) {
                    this.selectedDate = payload.hoje;
                }
                this.lastHoje = payload.hoje;
            }

            this.boardData = payload;

            const dateInput = document.getElementById('checkin-date-input');
            if (dateInput && payload?.data_referencia) {
                dateInput.value = payload.data_referencia;
                this.selectedDate = payload.data_referencia;
            }

            const clockEl = document.getElementById('checkin-smart-clock-badge');
            if (clockEl && payload) {
                const horaLabel = payload.horario_atual_label || '--:--';
                const grade = payload.grade_ativa;
                if (grade && grade.possui_turmas_cadastradas) {
                    if (grade.dentro_da_grade && grade.turma_atual?.nome) {
                        clockEl.textContent = `🕒 ${horaLabel} • Em aula: ${grade.turma_atual.nome}`;
                        clockEl.title = 'Horário dentro da grade de turmas — duplo clique na foto confirma direto.';
                    } else {
                        clockEl.textContent = `🕒 ${horaLabel} • Fora da grade`;
                        clockEl.title = 'Horário fora da grade cadastrada — clicar na foto abrirá o modal manual.';
                    }
                } else {
                    clockEl.textContent = `🕒 Agora: ${horaLabel}`;
                    clockEl.title = '';
                }
            }

            this.renderPendingGrid();
            this.renderRegisteredGrid();
        } catch (err) {
            console.error('Erro ao carregar painel inteligente de check-ins:', err);
            pendingGrid.innerHTML = `<div class="checkin-grid-empty" style="color: #fca5a5;">Erro ao carregar painel de chamadas: ${UI.escapeHtml(err.message)}</div>`;
        }
    },

    getSafeStudentAvatar(fotoUrl, fullName) {
        const fallback = `https://ui-avatars.com/api/?name=${encodeURIComponent(fullName || 'Atleta')}&background=0f172a&color=f8fafc&bold=true`;
        const safe = UI.getSafeImageUrl(fotoUrl, '');
        return safe || fallback;
    },

    normalizeSearchStr(str) {
        return String(str || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim();
    },

    matchesSearch(item) {
        if (!this.searchTerm) return true;
        const term = this.normalizeSearchStr(this.searchTerm);
        const nomeFull = this.normalizeSearchStr(item.nome_completo || item.aluno_nome);
        const nomeCurto = this.normalizeSearchStr(item.nome_curto);
        const mod = this.normalizeSearchStr(item.modalidade_nome);
        return nomeFull.includes(term) || nomeCurto.includes(term) || mod.includes(term);
    },

    renderPendingTileHtml(a) {
        const aid = Number(a.id);
        const avatarSrc = this.getSafeStudentAvatar(a.foto_perfil_url, a.nome_completo);
        const isFirst = Boolean(a.is_primeiro_checkin);
        const isCurrentSlot = Number(a.prioridade_grupo) === 1;
        const slotClass = isFirst ? 'is-first' : (isCurrentSlot ? 'is-current-slot' : '');
        const subHora = isFirst
            ? '1º check-in'
            : (a.horario_habitual_hora !== null && a.horario_habitual_hora !== undefined
                ? `~${String(a.horario_habitual_hora).padStart(2, '0')}h`
                : 'Ativo');
        const ultimoTxt = a.ultimo_checkin_data
            ? ` • Último treino: ${UI.formatDate(a.ultimo_checkin_data)} às ${a.ultimo_checkin_hora || '--:--'}`
            : '';
        const tooltip = `${a.nome_completo} • ${a.modalidade_nome || 'Geral'}${ultimoTxt} • Duplo clique para confirmar`;

        return `
            <button type="button" class="checkin-student-tile ${slotClass}" data-aluno-id="${aid}" title="${UI.escapeHtml(tooltip)}">
                <div class="checkin-tile-avatar-wrap">
                    <img src="${UI.escapeHtml(avatarSrc)}" alt="${UI.escapeHtml(a.nome_curto)}" class="checkin-tile-avatar" loading="lazy">
                    ${isFirst ? `<span class="checkin-tile-badge first">NOVO</span>` : ''}
                    <span class="checkin-tile-arm-overlay">Clique 2x ✓</span>
                </div>
                <span class="checkin-tile-name">${UI.escapeHtml(a.nome_curto)}</span>
                <span class="checkin-tile-subtime">${UI.escapeHtml(subHora)}</span>
            </button>
        `;
    },

    renderPendingGrid() {
        const grid = document.getElementById('checkin-pending-grid');
        const countEl = document.getElementById('checkin-pending-count');
        if (!grid) return;

        const rawList = Array.isArray(this.boardData?.pendentes) ? this.boardData.pendentes : [];
        const list = rawList.filter(item => this.matchesSearch(item));

        if (countEl) {
            countEl.textContent = `${list.length} aguardando`;
        }

        if (list.length === 0) {
            grid.innerHTML = `<div class="checkin-grid-empty">${this.searchTerm
                ? 'Nenhum aluno pendente encontrado para essa busca.'
                : 'Todos os alunos ativos já confirmaram presença na data selecionada!'
            }</div>`;
            return;
        }

        const firstGroup = list.filter(a => a.is_primeiro_checkin);
        const currentGroup = list.filter(a => !a.is_primeiro_checkin && Number(a.prioridade_grupo) === 1);
        const othersGroup = list.filter(a => !a.is_primeiro_checkin && Number(a.prioridade_grupo) !== 1);

        const sections = [];
        if (firstGroup.length > 0) {
            sections.push({
                cls: 'first',
                title: `🆕 Primeiro Check-in (${firstGroup.length})`,
                items: firstGroup
            });
        }
        if (currentGroup.length > 0) {
            sections.push({
                cls: 'current',
                title: `⚡ Costumam treinar neste horário (${currentGroup.length})`,
                items: currentGroup
            });
        }
        if (othersGroup.length > 0) {
            sections.push({
                cls: 'others',
                title: currentGroup.length > 0 || firstGroup.length > 0
                    ? `👥 Demais alunos ativos (${othersGroup.length})`
                    : `👥 Alunos ativos (${othersGroup.length})`,
                items: othersGroup
            });
        }

        grid.innerHTML = sections.map(sec => `
            <div class="checkin-group-section">
                <div class="checkin-group-label ${sec.cls}">${UI.escapeHtml(sec.title)}</div>
                <div class="checkin-photo-grid">
                    ${sec.items.map(a => this.renderPendingTileHtml(a)).join('')}
                </div>
            </div>
        `).join('');
    },

    renderRegisteredGrid() {
        const grid = document.getElementById('checkin-registered-grid');
        const countEl = document.getElementById('checkin-registered-count');
        if (!grid) return;

        const rawList = Array.isArray(this.boardData?.registrados) ? this.boardData.registrados : [];
        const list = rawList.filter(item => this.matchesSearch(item));

        if (countEl) {
            countEl.textContent = `${list.length} ${list.length === 1 ? 'confirmado' : 'confirmados'}`;
        }

        if (list.length === 0) {
            grid.innerHTML = `<div class="checkin-grid-empty">Nenhum check-in registrado na data selecionada.</div>`;
            return;
        }

        grid.innerHTML = list.map((r) => {
            const checkinId = Number(r.checkin_id || r.id);
            const alunoId = Number(r.aluno_id || r.id);
            const avatarSrc = this.getSafeStudentAvatar(r.foto_perfil_url, r.nome_completo);
            const isBlocked = r.status && r.status !== 'aprovado';
            const horaBadge = r.hora_checkin ? `✓ ${r.hora_checkin}` : '✓ Hoje';
            const origemTxt = r.registro_avulso
                ? 'Aula Avulsa / Particular'
                : (r.turma_nome ? r.turma_nome : (r.modalidade_nome || 'Geral'));
            const tooltip = `${r.nome_completo} (${origemTxt}) às ${r.hora_checkin || '--:--'} • Duplo clique para desfazer`;

            return `
                <button type="button" class="checkin-student-tile registered ${isBlocked ? 'is-blocked' : ''}" data-checkin-id="${checkinId}" data-aluno-id="${alunoId}" title="${UI.escapeHtml(tooltip)}">
                    <div class="checkin-tile-avatar-wrap">
                        <img src="${UI.escapeHtml(avatarSrc)}" alt="${UI.escapeHtml(r.nome_curto)}" class="checkin-tile-avatar" loading="lazy">
                        <span class="checkin-tile-badge ${isBlocked ? 'blocked' : 'done'}">${UI.escapeHtml(horaBadge)}</span>
                        <span class="checkin-tile-arm-overlay undo">Clique 2x ↩</span>
                    </div>
                    <span class="checkin-tile-name">${UI.escapeHtml(r.nome_curto)}</span>
                </button>
            `;
        }).join('');
    },

    parseTimeToMinutes(timeStr) {
        if (!timeStr) return null;
        const m = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})/);
        if (!m) return null;
        const hh = parseInt(m[1], 10);
        const mm = parseInt(m[2], 10);
        if (Number.isNaN(hh) || Number.isNaN(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
        return (hh * 60) + mm;
    },

    getBrazilNowClient() {
        const brDate = new Date(Date.now() - (3 * 60 * 60 * 1000));
        const codes = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB'];
        return {
            weekdayCode: codes[brDate.getUTCDay()] || 'SEG',
            minutesOfDay: (brDate.getUTCHours() * 60) + brDate.getUTCMinutes()
        };
    },

    getActiveScheduleState(modalidadeId = null) {
        if (Array.isArray(this.turmas) && this.turmas.length > 0) {
            const now = this.getBrazilNowClient();
            const preMargin = 30;
            const postMargin = 30;
            const modFilter = modalidadeId ? Number(modalidadeId) : null;

            const matches = [];
            for (const t of this.turmas) {
                const startMin = this.parseTimeToMinutes(t.horario_inicio_hm || t.horario_inicio);
                if (startMin === null) continue;
                const parsedEnd = this.parseTimeToMinutes(t.horario_fim_hm || t.horario_fim);
                const endMin = (parsedEnd !== null && parsedEnd > startMin) ? parsedEnd : (startMin + 60);
                const diasSet = new Set(
                    String(t.dias_semana || '')
                        .split(',')
                        .map(d => d.trim().toUpperCase())
                        .filter(Boolean)
                );
                if (diasSet.size > 0 && !diasSet.has(now.weekdayCode)) continue;
                if (now.minutesOfDay >= (startMin - preMargin) && now.minutesOfDay <= (endMin + postMargin)) {
                    matches.push({ ...t, startMin });
                }
            }

            matches.sort((a, b) => {
                if (modFilter) {
                    const aMod = Number(a.modalidade_id) === modFilter ? 0 : 1;
                    const bMod = Number(b.modalidade_id) === modFilter ? 0 : 1;
                    if (aMod !== bMod) return aMod - bMod;
                }
                return Math.abs(now.minutesOfDay - a.startMin) - Math.abs(now.minutesOfDay - b.startMin);
            });

            return {
                hasScheduledTurmas: true,
                inSchedule: matches.length > 0,
                activeTurma: matches[0] || null
            };
        }

        const grade = this.boardData?.grade_ativa;
        if (grade) {
            return {
                hasScheduledTurmas: Boolean(grade.possui_turmas_cadastradas),
                inSchedule: Boolean(grade.dentro_da_grade),
                activeTurma: grade.turma_atual || null
            };
        }

        return { hasScheduledTurmas: false, inSchedule: true, activeTurma: null };
    },

    updateManualTipoRegistroUI() {
        const tipo = document.querySelector('input[name="checkin-tipo-registro"]:checked')?.value || 'turma';
        const isAvulso = tipo === 'avulso';
        const turmaWrap = document.getElementById('checkin-turma-wrap');
        const avulsoNote = document.getElementById('checkin-avulso-note');
        if (turmaWrap) turmaWrap.style.display = isAvulso ? 'none' : 'block';
        if (avulsoNote) avulsoNote.style.display = isAvulso ? 'block' : 'none';

        document.querySelectorAll('.checkin-tipo-option').forEach((labelEl) => {
            const input = labelEl.querySelector('input[type="radio"]');
            labelEl.classList.toggle('is-active', Boolean(input?.checked));
        });
    },

    async confirmQuickCheckin(alunoId) {
        if (this.inFlightStudents.has(alunoId)) return;

        const candidate = (this.boardData?.pendentes || []).find(p => Number(p.id) === Number(alunoId));
        const scheduleState = this.getActiveScheduleState(candidate?.modalidade_id);
        if (scheduleState.hasScheduledTurmas && !scheduleState.inSchedule) {
            UI.showToast('Horário fora da grade cadastrada. Selecione a turma ou registre como Aula Avulsa/Particular.', 'info');
            this.openCheckinModal(alunoId, { outsideSchedule: true });
            return;
        }

        this.inFlightStudents.add(alunoId);

        const tileEl = document.querySelector(`#checkin-pending-grid .checkin-student-tile[data-aluno-id="${alunoId}"]`);
        if (tileEl) tileEl.classList.add('is-processing');

        try {
            const payload = {
                aluno_id: alunoId,
                rapido: true,
                metodo: 'manual_professor'
            };
            if (candidate && candidate.modalidade_id) {
                payload.modalidade_id = Number(candidate.modalidade_id);
            }
            if (scheduleState.activeTurma?.id) {
                payload.turma_id = Number(scheduleState.activeTurma.id);
            }

            const res = await API.post('/checkins', payload);
            UI.showToast(res.message || 'Check-in confirmado!', res.status === 'aprovado' ? 'success' : 'warning');

            if (this.boardData) {
                const pendingList = Array.isArray(this.boardData.pendentes) ? this.boardData.pendentes : [];
                const idx = pendingList.findIndex(p => Number(p.id) === Number(alunoId));
                const movedStudent = idx >= 0 ? pendingList.splice(idx, 1)[0] : candidate;

                const chk = res.checkin || {};
                const registeredList = Array.isArray(this.boardData.registrados) ? this.boardData.registrados : [];
                const alreadyIdx = registeredList.findIndex(r => Number(r.aluno_id) === Number(alunoId));
                const newEntry = {
                    checkin_id: Number(chk.id || res.id),
                    id: alunoId,
                    aluno_id: alunoId,
                    nome_completo: chk.aluno_nome || movedStudent?.nome_completo || 'Atleta',
                    nome_curto: movedStudent?.nome_curto || String(chk.aluno_nome || 'Atleta').split(/\s+/)[0],
                    foto_perfil_url: chk.foto_perfil_url || movedStudent?.foto_perfil_url || null,
                    modalidade_id: Number(chk.modalidade_id || movedStudent?.modalidade_id || 0),
                    modalidade_nome: chk.modalidade_nome || movedStudent?.modalidade_nome || 'Geral',
                    turma_id: chk.turma_id ? Number(chk.turma_id) : null,
                    turma_nome: chk.turma_nome || scheduleState.activeTurma?.nome || null,
                    registro_avulso: Boolean(chk.registro_avulso),
                    data_hora_checkin: chk.data_hora_checkin || new Date().toISOString(),
                    hora_checkin: chk.hora_checkin || '',
                    status: chk.status || res.status || 'aprovado',
                    motivo_bloqueio: chk.motivo_bloqueio || res.motivo_bloqueio || null
                };
                if (alreadyIdx === -1) {
                    registeredList.unshift(newEntry);
                }

                this.renderPendingGrid();
                this.renderRegisteredGrid();
            }

            if (window.DashboardModule) DashboardModule.loadDashboard();
            if (window.AlunosModule) AlunosModule.loadAlunos();
        } catch (err) {
            if (tileEl) tileEl.classList.remove('is-processing');
            if (err?.code === 'OUTSIDE_SCHEDULE' || err?.data?.requires_manual) {
                UI.showToast(err.message || 'Horário fora da grade. Escolha a turma ou registre como avulso.', 'info');
                this.openCheckinModal(alunoId, { outsideSchedule: true });
                return;
            }
            UI.showToast(err.message || 'Erro ao confirmar check-in.', 'error');
        } finally {
            this.inFlightStudents.delete(alunoId);
        }
    },

    async undoCheckin(checkinId) {
        if (this.inFlightUndoCheckins.has(checkinId)) return;
        this.inFlightUndoCheckins.add(checkinId);

        const tileEl = document.querySelector(`#checkin-registered-grid .checkin-student-tile[data-checkin-id="${checkinId}"]`);
        if (tileEl) tileEl.classList.add('is-processing');

        try {
            const res = await API.delete(`/checkins/${checkinId}`);
            UI.showToast(res.message || 'Check-in desfeito!', 'info');

            await this.loadSmartBoard();
            if (window.DashboardModule) DashboardModule.loadDashboard();
            if (window.AlunosModule) AlunosModule.loadAlunos();
        } catch (err) {
            if (tileEl) tileEl.classList.remove('is-processing');
            UI.showToast(err.message || 'Erro ao desfazer check-in.', 'error');
        } finally {
            this.inFlightUndoCheckins.delete(checkinId);
        }
    },

    getSelectableAlunosList() {
        if (window.AlunosModule && Array.isArray(AlunosModule.alunosList) && AlunosModule.alunosList.length > 0) {
            return AlunosModule.alunosList;
        }
        const pending = Array.isArray(this.boardData?.pendentes) ? this.boardData.pendentes : [];
        const registered = Array.isArray(this.boardData?.registrados) ? this.boardData.registrados : [];
        const map = new Map();
        [...pending, ...registered].forEach((a) => {
            const id = Number(a.aluno_id || a.id);
            if (id && !map.has(id)) {
                map.set(id, {
                    id,
                    nome_completo: a.nome_completo,
                    foto_perfil_url: a.foto_perfil_url,
                    modalidade_id: a.modalidade_id || null,
                    modalidade_nome: a.modalidade_nome || 'Geral'
                });
            }
        });
        return Array.from(map.values());
    },

    updateManualSelectedHint(nomeSelecionado) {
        const hintEl = document.getElementById('checkin-aluno-selected-hint');
        const clearBtn = document.getElementById('btn-clear-checkin-aluno');
        if (clearBtn) {
            const searchVal = document.getElementById('checkin-aluno-search')?.value || '';
            clearBtn.style.display = (nomeSelecionado || searchVal) ? 'inline-flex' : 'none';
        }
        if (hintEl) {
            if (nomeSelecionado) {
                hintEl.textContent = `✓ Selecionado: ${nomeSelecionado}`;
                hintEl.style.color = '#10b981';
            } else {
                hintEl.textContent = 'Digite o nome e clique no aluno desejado';
                hintEl.style.color = 'var(--text-muted)';
            }
        }
    },

    renderAlunoAutocomplete(query = '') {
        const listEl = document.getElementById('checkin-aluno-autocomplete');
        if (!listEl) return;

        const normQuery = this.normalizeSearchStr(query);
        const alunos = this.getSelectableAlunosList();
        const filtered = alunos
            .filter(a => !normQuery || this.normalizeSearchStr(a.nome_completo).includes(normQuery))
            .slice(0, 12);

        if (filtered.length === 0) {
            listEl.innerHTML = `<div class="checkin-autocomplete-empty">Nenhum aluno encontrado para "${UI.escapeHtml(query)}".</div>`;
            listEl.style.display = 'block';
            return;
        }

        listEl.innerHTML = filtered.map((a) => {
            const aid = Number(a.id);
            const avatar = this.getSafeStudentAvatar(a.foto_perfil_url, a.nome_completo);
            const modId = Number(a.modalidade_id || 0);
            return `
                <button type="button" class="checkin-autocomplete-item"
                    data-aluno-id="${aid}"
                    data-nome="${UI.escapeHtml(a.nome_completo)}"
                    data-mod-id="${modId}">
                    <img src="${UI.escapeHtml(avatar)}" alt="" class="checkin-autocomplete-avatar">
                    <div class="checkin-autocomplete-meta">
                        <strong>${UI.escapeHtml(a.nome_completo)}</strong>
                        <span>${UI.escapeHtml(a.modalidade_nome || 'Geral')}</span>
                    </div>
                </button>
            `;
        }).join('');
        listEl.style.display = 'block';
    },

    selectManualAluno(alunoId, nome, modalidadeId = 0) {
        const hiddenEl = document.getElementById('checkin-aluno-id');
        const searchEl = document.getElementById('checkin-aluno-search');
        const listEl = document.getElementById('checkin-aluno-autocomplete');
        const modEl = document.getElementById('checkin-modalidade-id');

        if (hiddenEl) hiddenEl.value = String(alunoId);
        if (searchEl) searchEl.value = nome;
        if (listEl) listEl.style.display = 'none';
        if (modEl && modalidadeId > 0) {
            const hasOption = Array.from(modEl.options).some(opt => Number(opt.value) === Number(modalidadeId));
            if (hasOption) modEl.value = String(modalidadeId);
        }
        this.updateManualSelectedHint(nome);
    },

    clearManualAluno() {
        const hiddenEl = document.getElementById('checkin-aluno-id');
        const searchEl = document.getElementById('checkin-aluno-search');
        const listEl = document.getElementById('checkin-aluno-autocomplete');
        if (hiddenEl) hiddenEl.value = '';
        if (searchEl) searchEl.value = '';
        if (listEl) listEl.style.display = 'none';
        this.updateManualSelectedHint('');
    },

    openCheckinModal(preSelectedAlunoId = null, options = {}) {
        const selectMod = document.getElementById('checkin-modalidade-id');
        if (selectMod && window.AlunosModule && AlunosModule.modalidades) {
            selectMod.innerHTML = '<option value="">Selecione a modalidade</option>';
            AlunosModule.modalidades.forEach(m => {
                selectMod.innerHTML += `<option value="${Number(m.id)}">${UI.escapeHtml(m.nome)}</option>`;
            });
            if (selectMod.options.length > 1) {
                selectMod.selectedIndex = 1;
            }
        }

        const outsideAlert = document.getElementById('checkin-outside-schedule-alert');
        if (outsideAlert) {
            outsideAlert.style.display = options?.outsideSchedule ? 'flex' : 'none';
        }

        const radioTurma = document.getElementById('checkin-tipo-turma');
        const radioAvulso = document.getElementById('checkin-tipo-avulso');
        const hasTurmas = Array.isArray(this.turmas) && this.turmas.length > 0;
        if (radioTurma && radioAvulso) {
            if (options?.avulso || !hasTurmas) {
                radioAvulso.checked = true;
            } else {
                radioTurma.checked = true;
            }
        }

        const selectTurma = document.getElementById('checkin-turma-id');
        if (selectTurma) {
            selectTurma.value = '';
        }

        if (preSelectedAlunoId) {
            const alunos = this.getSelectableAlunosList();
            const found = alunos.find(a => Number(a.id) === Number(preSelectedAlunoId));
            if (found) {
                this.selectManualAluno(Number(found.id), found.nome_completo, Number(found.modalidade_id || 0));
            } else {
                this.clearManualAluno();
            }
        } else {
            this.clearManualAluno();
        }

        if (selectTurma && hasTurmas && !options?.outsideSchedule && !options?.avulso) {
            const modVal = document.getElementById('checkin-modalidade-id')?.value || null;
            const sched = this.getActiveScheduleState(modVal);
            if (sched.inSchedule && sched.activeTurma?.id) {
                selectTurma.value = String(sched.activeTurma.id);
            }
        }

        this.updateManualTipoRegistroUI();
        UI.openModal('modal-checkin');
        if (!preSelectedAlunoId) {
            setTimeout(() => document.getElementById('checkin-aluno-search')?.focus(), 80);
        }
    },

    quickCheckin(alunoId) {
        this.openCheckinModal(alunoId);
    },

    async handleSubmitCheckin(e) {
        e.preventDefault();
        let aluno_id = document.getElementById('checkin-aluno-id')?.value || '';
        const searchTexto = (document.getElementById('checkin-aluno-search')?.value || '').trim();

        // Caso o usuário tenha digitado o nome exato sem clicar no dropdown, tenta casar automaticamente
        if (!aluno_id && searchTexto) {
            const norm = this.normalizeSearchStr(searchTexto);
            const matches = this.getSelectableAlunosList().filter(a => this.normalizeSearchStr(a.nome_completo) === norm);
            if (matches.length === 1) {
                aluno_id = String(matches[0].id);
            }
        }

        const modalidade_id = document.getElementById('checkin-modalidade-id')?.value || '';
        const tipoRegistro = document.querySelector('input[name="checkin-tipo-registro"]:checked')?.value || 'turma';
        const isAvulso = tipoRegistro === 'avulso';
        const turma_id = isAvulso ? null : (document.getElementById('checkin-turma-id')?.value || null);

        if (!aluno_id) {
            UI.showToast('Digite o nome e selecione o aluno na lista.', 'warning');
            document.getElementById('checkin-aluno-search')?.focus();
            return;
        }
        if (!modalidade_id) {
            UI.showToast('Selecione a modalidade do treino.', 'warning');
            return;
        }
        if (!isAvulso && Array.isArray(this.turmas) && this.turmas.length > 0 && !turma_id) {
            UI.showToast('Selecione uma turma da grade ou escolha "Registro Avulso".', 'warning');
            document.getElementById('checkin-turma-id')?.focus();
            return;
        }

        try {
            const res = await API.post('/checkins', {
                aluno_id,
                modalidade_id,
                turma_id,
                registro_avulso: isAvulso,
                metodo: 'manual_professor'
            });

            UI.showToast(res.message, res.status === 'aprovado' ? 'success' : 'warning');
            UI.closeModal('modal-checkin');
            await this.loadSmartBoard();
            if (window.DashboardModule) DashboardModule.loadDashboard();
            if (window.AlunosModule) AlunosModule.loadAlunos();
            if (window.AlunoDetalhesModule && Number(AlunoDetalhesModule.currentAlunoId) === Number(aluno_id)) {
                AlunoDetalhesModule.openDossier(aluno_id);
            }
        } catch (err) {
            UI.showToast(err.message, 'error');
        }
    },

    // =========================================================================
    // GESTÃO DE TURMAS, DIAS DA SEMANA E HORÁRIOS
    // =========================================================================
    async openTurmasModal() {
        await Promise.all([
            this.populateTurmaFormSelects(),
            this.loadTurmas()
        ]);
        this.resetTurmaForm();
        this.renderTurmasList();
        UI.openModal('modal-gerenciar-turmas');
    },

    async populateTurmaFormSelects() {
        let modalidadesList = (window.AlunosModule && Array.isArray(AlunosModule.modalidades) && AlunosModule.modalidades.length > 0)
            ? AlunosModule.modalidades
            : [];
        if (modalidadesList.length === 0) {
            try {
                const modRes = await API.get('/modalidades');
                modalidadesList = modRes.data || [];
            } catch { /* ignore */ }
        }

        const modSelect = document.getElementById('turma-modalidade-id');
        if (modSelect) {
            const cur = modSelect.value;
            modSelect.innerHTML = '<option value="">Selecione a modalidade</option>';
            modalidadesList.forEach((m) => {
                modSelect.innerHTML += `<option value="${Number(m.id)}">${UI.escapeHtml(m.nome)}</option>`;
            });
            if (cur) modSelect.value = cur;
            else if (modSelect.options.length > 1) modSelect.selectedIndex = 1;
        }

        if (this.professoresCache.length === 0) {
            try {
                const profRes = await API.get('/modalidades/equipe/professores');
                this.professoresCache = profRes.data || [];
            } catch {
                this.professoresCache = [];
            }
        }

        const profSelect = document.getElementById('turma-professor-id');
        if (profSelect) {
            const curP = profSelect.value;
            profSelect.innerHTML = '<option value="">Sem professor fixo</option>';
            this.professoresCache.forEach((p) => {
                profSelect.innerHTML += `<option value="${Number(p.id)}">${UI.escapeHtml(p.nome)}</option>`;
            });
            if (curP) profSelect.value = curP;
        }
    },

    resetTurmaForm() {
        document.getElementById('turma-edit-id').value = '';
        document.getElementById('turma-nome').value = '';
        document.getElementById('turma-horario-inicio').value = '';
        document.getElementById('turma-horario-fim').value = '';
        document.getElementById('turma-capacidade').value = '';
        const profSelect = document.getElementById('turma-professor-id');
        if (profSelect) profSelect.value = '';

        document.querySelectorAll('#turma-days-picker input[type="checkbox"]').forEach((chk) => {
            chk.checked = false;
        });

        const titleEl = document.getElementById('turma-form-title');
        if (titleEl) titleEl.textContent = 'Nova Turma';
        const cancelBtn = document.getElementById('btn-cancel-edit-turma');
        if (cancelBtn) cancelBtn.style.display = 'none';
        const saveBtn = document.getElementById('btn-salvar-turma');
        if (saveBtn) saveBtn.textContent = 'Salvar Turma';
    },

    startEditTurma(turmaId) {
        const turma = this.turmas.find(t => Number(t.id) === Number(turmaId));
        if (!turma) return;

        document.getElementById('turma-edit-id').value = String(turma.id);
        document.getElementById('turma-nome').value = turma.nome || '';
        document.getElementById('turma-modalidade-id').value = String(turma.modalidade_id || '');
        document.getElementById('turma-professor-id').value = turma.professor_id ? String(turma.professor_id) : '';
        document.getElementById('turma-horario-inicio').value = turma.horario_inicio_hm || String(turma.horario_inicio || '').slice(0, 5);
        document.getElementById('turma-horario-fim').value = turma.horario_fim_hm || String(turma.horario_fim || '').slice(0, 5);
        document.getElementById('turma-capacidade').value = turma.capacidade_maxima ? String(turma.capacidade_maxima) : '';

        const diasSet = new Set(
            String(turma.dias_semana || '')
                .split(',')
                .map(d => d.trim().toUpperCase())
                .filter(Boolean)
        );
        document.querySelectorAll('#turma-days-picker input[type="checkbox"]').forEach((chk) => {
            chk.checked = diasSet.has(chk.value.toUpperCase());
        });

        const titleEl = document.getElementById('turma-form-title');
        if (titleEl) titleEl.textContent = `Editando Turma: ${turma.nome}`;
        const cancelBtn = document.getElementById('btn-cancel-edit-turma');
        if (cancelBtn) cancelBtn.style.display = 'inline-flex';
        const saveBtn = document.getElementById('btn-salvar-turma');
        if (saveBtn) saveBtn.textContent = 'Atualizar Turma';
    },

    renderTurmasList() {
        const container = document.getElementById('turmas-gerenciar-list');
        if (!container) return;

        if (!Array.isArray(this.turmas) || this.turmas.length === 0) {
            container.innerHTML = `<div class="checkin-grid-empty">Nenhuma turma cadastrada ainda. Use o formulário acima para criar a primeira turma.</div>`;
            return;
        }

        container.innerHTML = this.turmas.map((t) => {
            const tid = Number(t.id);
            const ini = t.horario_inicio_hm || String(t.horario_inicio || '').slice(0, 5);
            const fim = t.horario_fim_hm || String(t.horario_fim || '').slice(0, 5);
            const diasTags = String(t.dias_semana || '')
                .split(',')
                .map(d => d.trim())
                .filter(Boolean)
                .map(d => `<span class="turma-day-tag">${UI.escapeHtml(d)}</span>`)
                .join('');

            return `
                <div class="turma-item-card">
                    <div class="turma-item-info">
                        <div class="turma-item-title-row">
                            <strong>${UI.escapeHtml(t.nome)}</strong>
                            <span class="turma-mod-pill">${UI.escapeHtml(t.modalidade_nome)}</span>
                        </div>
                        <div class="turma-item-meta">
                            <span>🕒 ${UI.escapeHtml(ini)} – ${UI.escapeHtml(fim)}</span>
                            ${t.professor_nome ? `<span>👨‍🏫 ${UI.escapeHtml(t.professor_nome)}</span>` : ''}
                            ${t.capacidade_maxima ? `<span>👥 Máx. ${Number(t.capacidade_maxima)}</span>` : ''}
                        </div>
                        <div class="turma-item-days">${diasTags}</div>
                    </div>
                    <div class="turma-item-actions">
                        <button type="button" class="btn btn-secondary btn-sm" style="padding: 4px 9px; font-size: 11px; color: #38bdf8; border-color: rgba(56,189,248,0.35);" onclick="CheckinsModule.startEditTurma(${tid})">
                            ✏️ Editar
                        </button>
                        <button type="button" class="btn btn-secondary btn-sm" style="padding: 4px 9px; font-size: 11px; color: #fca5a5; border-color: rgba(239,68,68,0.35);" onclick="CheckinsModule.deleteTurma(${tid})">
                            Remover
                        </button>
                    </div>
                </div>
            `;
        }).join('');
    },

    async handleSubmitTurma(e) {
        e.preventDefault();
        const editId = document.getElementById('turma-edit-id')?.value || '';
        const diasSelecionados = Array.from(document.querySelectorAll('#turma-days-picker input[type="checkbox"]:checked'))
            .map(chk => chk.value);

        if (diasSelecionados.length === 0) {
            UI.showToast('Selecione pelo menos um dia da semana para a turma.', 'warning');
            return;
        }

        const payload = {
            nome: document.getElementById('turma-nome')?.value || '',
            modalidade_id: document.getElementById('turma-modalidade-id')?.value || '',
            professor_id: document.getElementById('turma-professor-id')?.value || null,
            dias_semana: diasSelecionados,
            horario_inicio: document.getElementById('turma-horario-inicio')?.value || '',
            horario_fim: document.getElementById('turma-horario-fim')?.value || '',
            capacidade_maxima: document.getElementById('turma-capacidade')?.value || null
        };

        const btn = document.getElementById('btn-salvar-turma');
        const origText = btn ? btn.textContent : 'Salvar Turma';
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Salvando...';
        }

        try {
            const res = editId
                ? await API.put(`/checkins/turmas/${editId}`, payload)
                : await API.post('/checkins/turmas', payload);

            UI.showToast(res.message || 'Turma salva com sucesso!', 'success');
            await this.loadTurmas();
            this.resetTurmaForm();
            this.renderTurmasList();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao salvar turma.', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = origText;
            }
        }
    },

    async deleteTurma(turmaId) {
        if (!confirm('Deseja remover esta turma da lista de seleção de horários? O histórico de check-ins anteriores será mantido.')) {
            return;
        }
        try {
            const res = await API.delete(`/checkins/turmas/${turmaId}`);
            UI.showToast(res.message || 'Turma removida!', 'success');
            await this.loadTurmas();
            this.renderTurmasList();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao remover turma.', 'error');
        }
    },

    // =========================================================================
    // EXTRAÇÃO DE DADOS DE PRESENÇAS (CSV EXCEL & RELATÓRIO IMPRIMÍVEL/PDF)
    // =========================================================================
    exportPreviewData: null,

    getLocalDateIso(offsetDays = 0) {
        const dt = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
        const y = dt.getFullYear();
        const m = String(dt.getMonth() + 1).padStart(2, '0');
        const d = String(dt.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    },

    async openExportModal() {
        await this.populateExportSelects();

        const iniEl = document.getElementById('export-checkin-inicio');
        const fimEl = document.getElementById('export-checkin-fim');
        if (iniEl && fimEl && (!iniEl.value || !fimEl.value)) {
            this.applyExportDatePreset('mes');
        } else {
            this.loadExportPreview();
        }

        UI.openModal('modal-exportar-checkins');
    },

    async populateExportSelects() {
        let modalidadesList = (window.AlunosModule && Array.isArray(AlunosModule.modalidades) && AlunosModule.modalidades.length > 0)
            ? AlunosModule.modalidades
            : [];
        if (modalidadesList.length === 0) {
            try {
                const modRes = await API.get('/modalidades');
                modalidadesList = modRes.data || [];
            } catch { /* ignore */ }
        }

        const modEl = document.getElementById('export-checkin-modalidade');
        if (modEl) {
            const curM = modEl.value || 'todas';
            modEl.innerHTML = '<option value="todas">Todas as modalidades</option>';
            modalidadesList.forEach((m) => {
                modEl.innerHTML += `<option value="${Number(m.id)}">${UI.escapeHtml(m.nome)}</option>`;
            });
            modEl.value = curM;
        }

        if (this.turmas.length === 0) {
            await this.loadTurmas();
        }
        const turmaEl = document.getElementById('export-checkin-turma');
        if (turmaEl) {
            const curT = turmaEl.value || 'todas';
            turmaEl.innerHTML = '<option value="todas">Todas as turmas</option>';
            this.turmas.forEach((t) => {
                turmaEl.innerHTML += `<option value="${Number(t.id)}">${UI.escapeHtml(t.nome)} (${UI.escapeHtml(t.dias_semana)})</option>`;
            });
            turmaEl.value = curT;
        }
    },

    applyExportDatePreset(preset) {
        const hojeIso = this.lastHoje || this.getLocalDateIso(0);
        const [yStr, mStr] = hojeIso.split('-');
        const year = parseInt(yStr, 10);
        const month = parseInt(mStr, 10);

        let inicio = hojeIso;
        let fim = hojeIso;

        if (preset === '7dias') {
            inicio = this.getLocalDateIso(-6);
            fim = hojeIso;
        } else if (preset === 'mes') {
            inicio = `${year}-${String(month).padStart(2, '0')}-01`;
            fim = hojeIso;
        } else if (preset === 'mes_anterior') {
            const prevMonth = month === 1 ? 12 : month - 1;
            const prevYear = month === 1 ? year - 1 : year;
            const lastDay = new Date(prevYear, prevMonth, 0).getDate();
            inicio = `${prevYear}-${String(prevMonth).padStart(2, '0')}-01`;
            fim = `${prevYear}-${String(prevMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
        }

        const iniEl = document.getElementById('export-checkin-inicio');
        const fimEl = document.getElementById('export-checkin-fim');
        if (iniEl) iniEl.value = inicio;
        if (fimEl) fimEl.value = fim;

        this.loadExportPreview();
    },

    getExportFilterParams(formato = 'json') {
        const params = new URLSearchParams();
        const inicio = document.getElementById('export-checkin-inicio')?.value || '';
        const fim = document.getElementById('export-checkin-fim')?.value || '';
        const tipo = document.getElementById('export-checkin-tipo')?.value || 'detalhado';
        const status = document.getElementById('export-checkin-status')?.value || 'todos';
        const mod = document.getElementById('export-checkin-modalidade')?.value || 'todas';
        const turma = document.getElementById('export-checkin-turma')?.value || 'todas';

        if (inicio) params.set('data_inicio', inicio);
        if (fim) params.set('data_fim', fim);
        params.set('tipo', tipo);
        params.set('status', status);
        if (mod && mod !== 'todas') params.set('modalidade_id', mod);
        if (turma && turma !== 'todas') params.set('turma_id', turma);
        params.set('formato', formato);

        return params;
    },

    async loadExportPreview() {
        const box = document.getElementById('export-checkin-preview');
        if (!box) return;

        box.innerHTML = `<div class="checkin-grid-empty" style="padding: 12px;">Calculando prévia do relatório...</div>`;

        try {
            const qs = this.getExportFilterParams('json').toString();
            const res = await API.get(`/checkins/exportar?${qs}`);
            this.exportPreviewData = res.data || null;

            const resumo = res.data?.resumo || {};
            const tipo = res.data?.tipo || 'detalhado';
            box.innerHTML = `
                <div class="export-preview-kpis">
                    <div class="dossie-cal-kpi rate">
                        <span class="kpi-label">${tipo === 'resumo_alunos' ? 'Total Presenças' : 'Check-ins no Período'}</span>
                        <strong class="kpi-val">${Number(resumo.total_registros || 0)}</strong>
                    </div>
                    <div class="dossie-cal-kpi ok">
                        <span class="kpi-label">Alunos Presentes</span>
                        <strong class="kpi-val">${Number(resumo.alunos_unicos || 0)}</strong>
                    </div>
                    <div class="dossie-cal-kpi">
                        <span class="kpi-label">${tipo === 'resumo_alunos' ? 'Alunos na Base' : 'Horário de Pico'}</span>
                        <strong class="kpi-val" style="color: #fbbf24;">${UI.escapeHtml(tipo === 'resumo_alunos' ? String(Number(resumo.total_alunos_base || 0)) : (resumo.horario_pico || '--'))}</strong>
                    </div>
                </div>
            `;
        } catch (err) {
            this.exportPreviewData = null;
            box.innerHTML = `<div class="checkin-grid-empty" style="padding: 12px; color: #fca5a5;">${UI.escapeHtml(err.message || 'Erro ao carregar prévia.')}</div>`;
        }
    },

    async downloadCheckinsCsv() {
        const btn = document.getElementById('btn-export-checkin-csv');
        const origHtml = btn ? btn.innerHTML : '📥 Baixar Planilha (CSV)';
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Gerando CSV...';
        }

        try {
            const params = this.getExportFilterParams('csv');
            const token = typeof API !== 'undefined' && API.getToken ? API.getToken() : localStorage.getItem('procombate_token');
            const res = await fetch(`/api/checkins/exportar?${params.toString()}`, {
                method: 'GET',
                headers: token ? { 'Authorization': `Bearer ${token}` } : {}
            });

            if (!res.ok) {
                let errMsg = 'Falha ao exportar planilha.';
                try {
                    const errJson = await res.json();
                    if (errJson.error) errMsg = errJson.error;
                } catch { /* ignore */ }
                throw new Error(errMsg);
            }

            const blob = await res.blob();
            const inicio = params.get('data_inicio') || 'inicio';
            const fim = params.get('data_fim') || 'fim';
            const tipo = params.get('tipo') || 'detalhado';
            const filename = `presencas-${tipo}-${inicio}-a-${fim}.csv`;

            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);

            UI.showToast('Planilha CSV baixada com sucesso!', 'success');
        } catch (err) {
            UI.showToast(err.message || 'Erro ao baixar planilha.', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = origHtml;
            }
        }
    },

    async printCheckinsReport() {
        try {
            const qs = this.getExportFilterParams('json').toString();
            const res = await API.get(`/checkins/exportar?${qs}`);
            const data = res.data || {};
            const registros = Array.isArray(data.registros) ? data.registros : [];
            const tipo = data.tipo || 'detalhado';
            const pIni = UI.formatDate(data.periodo?.data_inicio);
            const pFim = UI.formatDate(data.periodo?.data_fim);

            const headers = tipo === 'resumo_alunos'
                ? ['Aluno', 'Status', 'Modalidade', 'Total Presenças', 'Horário Habitual', 'Último Check-in', 'Dias s/ Treinar']
                : ['Data', 'Horário', 'Aluno', 'Modalidade', 'Turma', 'Status'];

            const bodyRows = registros.map((r) => {
                if (tipo === 'resumo_alunos') {
                    const ult = r.ultimo_checkin_data
                        ? `${UI.formatDate(r.ultimo_checkin_data)} ${r.ultimo_checkin_hora || ''}`.trim()
                        : 'Nunca registrou';
                    const habit = (r.horario_habitual_hora !== null && r.horario_habitual_hora !== undefined)
                        ? `${String(r.horario_habitual_hora).padStart(2, '0')}h`
                        : '-';
                    return `<tr>
                        <td><strong>${UI.escapeHtml(r.aluno_nome)}</strong></td>
                        <td>${UI.escapeHtml(r.status_cadastro || 'ativo')}</td>
                        <td>${UI.escapeHtml(r.modalidade_nome || 'Geral')}</td>
                        <td style="text-align:center;"><strong>${Number(r.total_presencas || 0)}</strong></td>
                        <td style="text-align:center;">${UI.escapeHtml(habit)}</td>
                        <td>${UI.escapeHtml(ult)}</td>
                        <td style="text-align:center;">${r.dias_sem_treinar !== null && r.dias_sem_treinar !== undefined ? Number(r.dias_sem_treinar) : '-'}</td>
                    </tr>`;
                }
                return `<tr>
                    <td>${UI.escapeHtml(UI.formatDate(r.data_local))}</td>
                    <td><strong>${UI.escapeHtml(r.hora_checkin || '')}</strong></td>
                    <td><strong>${UI.escapeHtml(r.aluno_nome)}</strong></td>
                    <td>${UI.escapeHtml(r.modalidade_nome || '')}</td>
                    <td>${UI.escapeHtml(r.turma_nome || 'Treino Livre')}</td>
                    <td>${UI.escapeHtml(r.status || 'aprovado')}</td>
                </tr>`;
            }).join('');

            const printWin = window.open('', '_blank', 'width=980,height=720');
            if (!printWin) {
                UI.showToast('Permita pop-ups para visualizar e imprimir o relatório em PDF.', 'warning');
                return;
            }

            const html = `<!DOCTYPE html>
                <html lang="pt-BR">
                <head>
                    <meta charset="UTF-8">
                    <title>Relatório de Presenças — PRO COMBATE</title>
                    <style>
                        body { font-family: Arial, sans-serif; color: #0f172a; padding: 24px; }
                        h1 { margin: 0 0 6px 0; font-size: 20px; }
                        .meta { font-size: 12.5px; color: #475569; margin-bottom: 16px; }
                        .kpis { display: flex; gap: 16px; margin-bottom: 16px; font-size: 13px; }
                        .kpi { border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 14px; background: #f8fafc; }
                        table { width: 100%; border-collapse: collapse; font-size: 12px; }
                        th, td { border: 1px solid #cbd5e1; padding: 7px 9px; text-align: left; }
                        th { background: #e2e8f0; font-weight: 700; }
                        tr:nth-child(even) td { background: #f8fafc; }
                        @media print { .no-print { display: none; } }
                    </style>
                </head>
                <body>
                    <h1>PRO COMBATE • Relatório de Presenças (${UI.escapeHtml(tipo === 'resumo_alunos' ? 'Resumo por Aluno' : 'Histórico Detalhado')})</h1>
                    <div class="meta">Período: ${UI.escapeHtml(pIni)} a ${UI.escapeHtml(pFim)} • Fuso horário: Feira de Santana, BA (GMT-3)</div>
                    <div class="kpis">
                        <div class="kpi"><strong>Total de Registros:</strong> ${Number(data.resumo?.total_registros || 0)}</div>
                        <div class="kpi"><strong>Alunos Presentes:</strong> ${Number(data.resumo?.alunos_unicos || 0)}</div>
                        ${data.resumo?.horario_pico ? `<div class="kpi"><strong>Horário de Pico:</strong> ${UI.escapeHtml(data.resumo.horario_pico)}</div>` : ''}
                    </div>
                    <table>
                        <thead><tr>${headers.map(h => `<th>${UI.escapeHtml(h)}</th>`).join('')}</tr></thead>
                        <tbody>${bodyRows || `<tr><td colspan="${headers.length}" style="text-align:center; padding: 20px;">Nenhum registro encontrado no período.</td></tr>`}</tbody>
                    </table>
                    <script>window.onload = function() { window.print(); };</script>
                </body>
                </html>`;

            printWin.document.open();
            printWin.document.write(html);
            printWin.document.close();
        } catch (err) {
            UI.showToast(err.message || 'Erro ao gerar relatório para impressão.', 'error');
        }
    },

    switchSubTab(tab) {
        const isFaltas = tab === 'faltas';
        this.activeSubTab = isFaltas ? 'faltas' : 'chamada';

        const btnChamada = document.getElementById('btn-tab-checkin-chamada');
        const btnFaltas = document.getElementById('btn-tab-checkin-faltas');
        const paneChamada = document.getElementById('checkin-tab-chamada');
        const paneFaltas = document.getElementById('checkin-tab-faltas');

        if (btnChamada) btnChamada.classList.toggle('active', !isFaltas);
        if (btnFaltas) btnFaltas.classList.toggle('active', isFaltas);
        if (paneChamada) paneChamada.style.display = isFaltas ? 'none' : 'block';
        if (paneFaltas) paneFaltas.style.display = isFaltas ? 'block' : 'none';

        if (isFaltas) {
            this.loadFaltasConsecutivas();
        }
    },

    async loadFaltasConsecutivas({ silent = false } = {}) {
        const tbody = document.getElementById('faltas-table-body');
        const status = document.getElementById('faltas-status-filter')?.value || 'ativo';
        const minFaltas = document.getElementById('faltas-min-filter')?.value || '0';
        const envio = document.getElementById('faltas-envio-filter')?.value || 'todos';
        const busca = document.getElementById('faltas-search-input')?.value?.trim() || '';

        if (!silent && tbody) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="6" style="text-align: center; padding: 30px; color: var(--text-muted);">
                        <div class="spinner" style="margin: 0 auto 8px;"></div>
                        Calculando faltas em sequência...
                    </td>
                </tr>
            `;
        }

        try {
            const params = new URLSearchParams({ status, min_faltas: minFaltas, envio });
            if (busca) params.set('busca', busca);

            const res = await API.get(`/checkins/faltas-consecutivas?${params.toString()}`);
            if (!res?.success) {
                throw new Error(res?.error || 'Falha ao consultar faltas em sequência.');
            }

            const lista = Array.isArray(res.data) ? res.data : [];
            const resumo = res.resumo || {};
            this.faltasData = lista;
            this.faltasAlertaCfg = resumo.alerta_automatico || null;

            const badge = document.getElementById('badge-checkin-faltas-alerta');
            if (badge && status === 'ativo' && Number(minFaltas) === 0 && envio === 'todos' && !busca) {
                const alertaCount = Number(resumo.em_alerta || 0);
                badge.textContent = String(alertaCount);
                badge.style.display = alertaCount > 0 ? 'inline-block' : 'none';
            }

            const kpiTotal = document.getElementById('faltas-kpi-total');
            const kpiCriticos = document.getElementById('faltas-kpi-criticos');
            const kpiAlerta = document.getElementById('faltas-kpi-alerta');
            const kpiAuto = document.getElementById('faltas-kpi-auto-status');

            if (kpiTotal) kpiTotal.textContent = String(Number(resumo.total || lista.length));
            if (kpiCriticos) kpiCriticos.textContent = String(Number(resumo.criticos || 0));
            if (kpiAlerta) kpiAlerta.textContent = String(Number(resumo.em_alerta || 0));
            if (kpiAuto) {
                const auto = resumo.alerta_automatico;
                if (auto && auto.ativo) {
                    kpiAuto.innerHTML = `<span style="color: #4ade80;">Ativo (${Number(auto.dias_sem_treino || 7)}+ dias)</span>`;
                } else {
                    kpiAuto.innerHTML = `<span style="color: #94a3b8;">Desativado (ative em Mensagens)</span>`;
                }
            }

            this.renderFaltasTable(lista);
        } catch (err) {
            if (!silent) {
                UI.showToast(err.message || 'Erro ao carregar faltas em sequência.', 'error');
                if (tbody) {
                    tbody.innerHTML = `
                        <tr>
                            <td colspan="6" style="text-align: center; padding: 28px; color: #fca5a5;">
                                ${UI.escapeHtml(err.message || 'Falha ao carregar faltas em sequência.')}
                            </td>
                        </tr>
                    `;
                }
            }
        }
    },

    renderFaltasTable(lista = []) {
        const tbody = document.getElementById('faltas-table-body');
        if (!tbody) return;

        if (!Array.isArray(lista) || lista.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="6" style="text-align: center; padding: 32px; color: var(--text-muted);">
                        Nenhum aluno encontrado para os filtros selecionados.
                    </td>
                </tr>
            `;
            return;
        }

        const riskBadgeMap = {
            critico: { bg: 'rgba(239, 68, 68, 0.18)', color: '#fca5a5', border: 'rgba(239, 68, 68, 0.45)', label: 'Crítico' },
            alerta: { bg: 'rgba(245, 158, 11, 0.18)', color: '#fcd34d', border: 'rgba(245, 158, 11, 0.45)', label: 'Alerta' },
            atencao: { bg: 'rgba(56, 189, 248, 0.16)', color: '#7dd3fc', border: 'rgba(56, 189, 248, 0.35)', label: 'Atenção' },
            ok: { bg: 'rgba(34, 197, 94, 0.14)', color: '#4ade80', border: 'rgba(34, 197, 94, 0.3)', label: 'Regular' }
        };

        tbody.innerHTML = lista.map((aluno) => {
            const safeId = Number(aluno.id);
            const nome = aluno.nome_completo || 'Aluno';
            const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(nome)}&background=0284c7&color=fff`;
            const avatarUrl = UI.getSafeImageUrl(aluno.foto_perfil_url, fallbackAvatar);
            const risk = riskBadgeMap[aluno.nivel_risco] || riskBadgeMap.ok;
            const faltas = Number(aluno.faltas_consecutivas || 0);
            const dias = Number(aluno.dias_sem_treinar || 0);
            const ultCheckin = aluno.ultimo_checkin_data ? UI.formatDate(aluno.ultimo_checkin_data) : 'Nunca treinou';
            const phone = aluno.telefone_whatsapp || 'Sem WhatsApp';
            const email = aluno.email || '';
            const jaEnviada = Boolean(aluno.mensagem_enviada);
            let enviadoEmFmt = '';
            if (jaEnviada && aluno.ultimo_aviso_em) {
                const dtAviso = new Date(aluno.ultimo_aviso_em);
                if (!Number.isNaN(dtAviso.getTime())) {
                    enviadoEmFmt = dtAviso.toLocaleString('pt-BR', {
                        day: '2-digit',
                        month: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit'
                    });
                }
            }
            const avisoPor = aluno.ultimo_aviso_por ? String(aluno.ultimo_aviso_por) : '';
            const rowHighlightStyle = jaEnviada
                ? 'cursor: pointer; box-shadow: inset 3px 0 0 #22c55e; background: rgba(34, 197, 94, 0.05);'
                : 'cursor: pointer;';

            return `
                <tr class="faltas-row-clickable" data-aluno-id="${safeId}" style="${rowHighlightStyle}" title="Clique para abrir o Dossiê 360° de ${UI.escapeHtml(nome)}">
                    <td>
                        <div style="display: flex; align-items: center; gap: 10px;">
                            <img src="${avatarUrl}" alt="${UI.escapeHtml(nome)}" style="width: 38px; height: 38px; border-radius: 50%; object-fit: cover; flex-shrink: 0;">
                            <div>
                                <div style="font-weight: 700; color: #fff; font-size: 13.5px;">${UI.escapeHtml(nome)}</div>
                                <div style="font-size: 11.5px; color: var(--text-muted); display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                                    <span>${UI.escapeHtml(aluno.modalidade_nome || 'Geral')}</span>
                                    <span>•</span>
                                    ${UI.renderStatusBadge(aluno.status || 'ativo')}
                                </div>
                            </div>
                        </div>
                    </td>
                    <td>
                        <span style="display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-weight: 800; font-size: 12px; background: ${risk.bg}; color: ${risk.color}; border: 1px solid ${risk.border};">
                            ${faltas} falta${faltas === 1 ? '' : 's'}
                            <span style="font-weight: 600; opacity: 0.85;">(${risk.label})</span>
                        </span>
                    </td>
                    <td>
                        <strong style="color: ${dias >= 7 ? '#fbbf24' : '#e2e8f0'};">${dias} dia${dias === 1 ? '' : 's'}</strong>
                    </td>
                    <td>
                        <span style="font-size: 12.5px; color: ${aluno.ultimo_checkin_data ? '#cbd5e1' : '#fca5a5'};">${UI.escapeHtml(ultCheckin)}</span>
                    </td>
                    <td>
                        <div style="font-size: 12px; color: #e2e8f0;">${UI.escapeHtml(phone)}</div>
                        ${email ? `<div style="font-size: 11px; color: var(--text-muted);">${UI.escapeHtml(email)}</div>` : ''}
                    </td>
                    <td style="text-align: right;">
                        ${jaEnviada ? `
                            <div style="display: inline-flex; flex-direction: column; align-items: flex-end; gap: 4px;">
                                <span style="display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: rgba(34, 197, 94, 0.16); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.35);">
                                    ✓ Mensagem enviada${enviadoEmFmt ? ` • ${UI.escapeHtml(enviadoEmFmt)}` : ''}
                                </span>
                                ${avisoPor ? `<span style="font-size: 10.5px; color: var(--text-muted);">por ${UI.escapeHtml(avisoPor)}</span>` : ''}
                                <button type="button" class="btn btn-secondary btn-sm btn-faltas-msg" data-msg-aluno-id="${safeId}" style="opacity: 0.85;">
                                    ✓ Enviada (Reenviar)
                                </button>
                            </div>
                        ` : `
                            <button type="button" class="btn btn-secondary btn-sm btn-faltas-msg" data-msg-aluno-id="${safeId}" style="border-color: rgba(34, 197, 94, 0.45); color: #4ade80;">
                                💬 Enviar Mensagem
                            </button>
                        `}
                    </td>
                </tr>
            `;
        }).join('');
    },

    ensureModalMensagemFalta() {
        let modal = document.getElementById('modal-checkin-msg-falta');
        if (modal) return modal;

        modal = document.createElement('div');
        modal.className = 'modal-overlay';
        modal.id = 'modal-checkin-msg-falta';
        modal.innerHTML = `
            <div class="modal-box" style="max-width: 520px;">
                <div class="modal-header">
                    <h3>Enviar Mensagem de Ausência</h3>
                    <button type="button" class="modal-close" onclick="UI.closeModal('modal-checkin-msg-falta')">&times;</button>
                </div>
                <form id="form-checkin-msg-falta">
                    <div class="modal-body">
                        <input type="hidden" id="msg-falta-aluno-id">
                        <div id="msg-falta-aluno-resumo" style="background: rgba(255,255,255,0.03); border: 1px solid var(--border-color); border-radius: 10px; padding: 12px 14px; margin-bottom: 12px;"></div>
                        <div id="msg-falta-already-sent-alert" style="display: none; background: rgba(34, 197, 94, 0.12); border: 1px solid rgba(34, 197, 94, 0.38); color: #86efac; border-radius: 8px; padding: 10px 12px; font-size: 12px; margin-bottom: 12px;"></div>

                        <div style="display: flex; gap: 16px; flex-wrap: wrap; margin-bottom: 12px;">
                            <label style="display: flex; align-items: center; gap: 6px; font-size: 13px; color: #e2e8f0; cursor: pointer;">
                                <input type="checkbox" id="msg-falta-wa" checked style="accent-color: #22c55e;">
                                <span>Enviar via WhatsApp</span>
                            </label>
                            <label style="display: flex; align-items: center; gap: 6px; font-size: 13px; color: #e2e8f0; cursor: pointer;">
                                <input type="checkbox" id="msg-falta-email" checked style="accent-color: #38bdf8;">
                                <span>Enviar via E-mail</span>
                            </label>
                            <label style="display: flex; align-items: center; gap: 6px; font-size: 13px; color: #e2e8f0; cursor: pointer;">
                                <input type="checkbox" id="msg-falta-link" checked style="accent-color: #f97316;">
                                <span>Incluir link do portal</span>
                            </label>
                        </div>

                        <div class="form-group" style="margin-bottom: 10px;">
                            <label class="form-label" for="msg-falta-titulo">Assunto / Título</label>
                            <input type="text" id="msg-falta-titulo" class="form-input" maxlength="120" value="Sentimos sua falta nos treinos!" required>
                        </div>

                        <div class="form-group" style="margin: 0;">
                            <label class="form-label" for="msg-falta-texto">Mensagem</label>
                            <textarea id="msg-falta-texto" class="form-input" rows="6" maxlength="1500" style="resize: vertical;" required></textarea>
                        </div>
                    </div>
                    <div class="modal-footer" style="justify-content: space-between; gap: 8px; flex-wrap: wrap;">
                        <a id="msg-falta-wa-web" href="#" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" style="text-decoration: none; display: none;">
                            Abrir WhatsApp Web
                        </a>
                        <div style="display: flex; gap: 8px; margin-left: auto;">
                            <button type="button" class="btn btn-secondary" onclick="UI.closeModal('modal-checkin-msg-falta')">Cancelar</button>
                            <button type="submit" class="btn btn-success" id="btn-enviar-msg-falta">Enviar Agora</button>
                        </div>
                    </div>
                </form>
            </div>
        `;
        document.body.appendChild(modal);

        document.getElementById('form-checkin-msg-falta')?.addEventListener('submit', (e) => this.submitMensagemFalta(e));
        document.getElementById('msg-falta-wa-web')?.addEventListener('click', () => {
            this.marcarEnvioWhatsAppWeb();
        });
        return modal;
    },

    async marcarEnvioWhatsAppWeb() {
        const alunoId = Number(document.getElementById('msg-falta-aluno-id')?.value);
        if (!alunoId) return;
        const aluno = (this.faltasData || []).find(a => Number(a.id) === alunoId);
        try {
            await API.post(`/checkins/faltas-consecutivas/${alunoId}/marcar-enviado`, {
                faltas: aluno?.faltas_consecutivas || 0,
                dias_sem_treinar: aluno?.dias_sem_treinar || 0
            });
            await this.loadFaltasConsecutivas({ silent: true });
        } catch {
            // Não bloqueia abertura do WhatsApp Web
        }
    },

    openModalMensagemFalta(alunoId) {
        const aluno = (this.faltasData || []).find(a => Number(a.id) === Number(alunoId));
        if (!aluno) {
            UI.showToast('Aluno não encontrado na listagem atual.', 'warning');
            return;
        }

        if (aluno.mensagem_enviada) {
            const dtAviso = aluno.ultimo_aviso_em ? new Date(aluno.ultimo_aviso_em) : null;
            const dtStr = dtAviso && !Number.isNaN(dtAviso.getTime())
                ? dtAviso.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
                : 'recentemente';
            const porStr = aluno.ultimo_aviso_por ? ` por ${aluno.ultimo_aviso_por}` : '';
            if (!confirm(`⚠️ Atenção: Já foi enviada uma mensagem de ausência para ${aluno.nome_completo} em ${dtStr}${porStr}.\n\nDeseja realmente enviar outra mensagem?`)) {
                return;
            }
        }

        this.ensureModalMensagemFalta();
        document.getElementById('msg-falta-aluno-id').value = String(Number(aluno.id));

        const alreadyAlertEl = document.getElementById('msg-falta-already-sent-alert');
        if (alreadyAlertEl) {
            if (aluno.mensagem_enviada) {
                const dtAviso = aluno.ultimo_aviso_em ? new Date(aluno.ultimo_aviso_em) : null;
                const dtStr = dtAviso && !Number.isNaN(dtAviso.getTime())
                    ? dtAviso.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
                    : 'recentemente';
                alreadyAlertEl.innerHTML = `<strong>✓ Já notificado:</strong> Último envio em <strong>${UI.escapeHtml(dtStr)}</strong>${aluno.ultimo_aviso_por ? ` por <strong>${UI.escapeHtml(aluno.ultimo_aviso_por)}</strong>` : ''}.`;
                alreadyAlertEl.style.display = 'block';
            } else {
                alreadyAlertEl.style.display = 'none';
                alreadyAlertEl.innerHTML = '';
            }
        }

        const resumoEl = document.getElementById('msg-falta-aluno-resumo');
        if (resumoEl) {
            resumoEl.innerHTML = `
                <div style="font-weight: 700; color: #fff; font-size: 14px;">${UI.escapeHtml(aluno.nome_completo)}</div>
                <div style="font-size: 12px; color: var(--text-muted); margin-top: 3px;">
                    <strong style="color: #fca5a5;">${Number(aluno.faltas_consecutivas || 0)} falta(s) seguidas</strong> •
                    ${Number(aluno.dias_sem_treinar || 0)} dia(s) sem treinar •
                    Último check-in: <strong>${UI.escapeHtml(aluno.ultimo_checkin_data ? UI.formatDate(aluno.ultimo_checkin_data) : 'Nunca treinou')}</strong>
                </div>
            `;
        }

        const primeiroNome = String(aluno.nome_completo || 'Atleta').trim().split(/\s+/)[0];
        const rawTpl = this.faltasAlertaCfg?.mensagem_padrao
            || '🥊 *PRO COMBATE — Sentimos sua falta nos treinos!*\n\nOlá, *{nome}*!\nNotamos que você está há *{dias_sem_treinar} dias* ({faltas} aulas seguidas) sem treinar.\nEstá tudo bem? Conte com nossa equipe para retomar seus treinos!\n\nAcesse seu portal: {link}';

        const previewMsg = rawTpl
            .split('{nome}').join(primeiroNome)
            .split('{faltas}').join(String(Number(aluno.faltas_consecutivas || 0)))
            .split('{dias_sem_treinar}').join(String(Number(aluno.dias_sem_treinar || 0)))
            .split('{ultimo_checkin}').join(aluno.ultimo_checkin_data ? UI.formatDate(aluno.ultimo_checkin_data) : 'Sem registro');

        const textoEl = document.getElementById('msg-falta-texto');
        if (textoEl) textoEl.value = previewMsg;

        const digits = String(aluno.telefone_whatsapp || '').replace(/\D/g, '');
        const waDigits = digits.length >= 10
            ? ((digits.length === 10 || digits.length === 11) && !digits.startsWith('55') ? `55${digits}` : digits)
            : '';
        const waWebEl = document.getElementById('msg-falta-wa-web');
        if (waWebEl) {
            const rawWaUrl = waDigits ? `https://wa.me/${waDigits}?text=${encodeURIComponent(previewMsg)}` : '';
            const safeUrl = rawWaUrl ? UI.sanitizeUrl(rawWaUrl) : '';
            if (safeUrl) {
                waWebEl.href = safeUrl;
                waWebEl.style.display = 'inline-flex';
            } else {
                waWebEl.style.display = 'none';
            }
        }

        UI.openModal('modal-checkin-msg-falta');
    },

    async submitMensagemFalta(e) {
        e.preventDefault();
        const alunoId = Number(document.getElementById('msg-falta-aluno-id')?.value);
        const enviar_whatsapp = document.getElementById('msg-falta-wa')?.checked === true;
        const enviar_email = document.getElementById('msg-falta-email')?.checked === true;
        const incluir_link = document.getElementById('msg-falta-link')?.checked !== false;
        const titulo = (document.getElementById('msg-falta-titulo')?.value || '').trim();
        const mensagem = (document.getElementById('msg-falta-texto')?.value || '').trim();

        if (!alunoId || !mensagem) {
            UI.showToast('Preencha a mensagem antes de enviar.', 'warning');
            return;
        }
        if (!enviar_whatsapp && !enviar_email) {
            UI.showToast('Selecione WhatsApp e/ou E-mail.', 'warning');
            return;
        }

        const aluno = (this.faltasData || []).find(a => Number(a.id) === alunoId);
        const btn = document.getElementById('btn-enviar-msg-falta');
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Enviando...';
        }

        try {
            const res = await API.post(`/checkins/faltas-consecutivas/${alunoId}/notificar`, {
                enviar_whatsapp,
                enviar_email,
                incluir_link,
                titulo,
                mensagem,
                faltas: aluno?.faltas_consecutivas || 0,
                dias_sem_treinar: aluno?.dias_sem_treinar || 0,
                ultimo_checkin: aluno?.ultimo_checkin_data || 'Sem registro'
            });
            UI.showToast(res.message || 'Mensagem enviada com sucesso!', 'success');
            UI.closeModal('modal-checkin-msg-falta');
            await this.loadFaltasConsecutivas({ silent: true });
        } catch (err) {
            UI.showToast(err.message || 'Erro ao enviar mensagem de ausência.', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = 'Enviar Agora';
            }
        }
    }
};

window.CheckinsModule = CheckinsModule;
