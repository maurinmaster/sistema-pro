// Módulo de Estatísticas e Dashboard
const DashboardModule = {
    kpiEventsBound: false,
    distEventsBound: false,
    lastDashboardData: null,
    distMode: 'graduacoes',

    async init() {
        this.bindKpiNavigation();
        this.bindDistributionToggle();
        if (!API.getToken()) return;
        await this.loadDashboard();
    },

    formatShortDisplayName(fullName) {
        const raw = String(fullName || '').trim().replace(/\s+/g, ' ');
        if (!raw) return { shortName: 'Aluno', fullFormatted: 'Aluno' };

        const lowercaseWords = new Set(['da', 'de', 'do', 'das', 'dos', 'e']);
        const words = raw.split(' ').map((word, idx) => {
            const lower = word.toLowerCase();
            if (idx > 0 && lowercaseWords.has(lower)) {
                return lower;
            }
            return lower.charAt(0).toUpperCase() + lower.slice(1);
        });

        const fullFormatted = words.join(' ');
        if (words.length <= 2) {
            return { shortName: fullFormatted, fullFormatted };
        }

        const first = words[0];
        const second = words[1];
        const last = words[words.length - 1];

        if (!lowercaseWords.has(second.toLowerCase())) {
            const composedThree = `${first} ${second} ${last}`;
            if (composedThree.length <= 22) {
                return { shortName: composedThree, fullFormatted };
            }
        }

        return { shortName: `${first} ${last}`, fullFormatted };
    },

    bindDistributionToggle() {
        if (this.distEventsBound) return;
        this.distEventsBound = true;

        const toggleWrap = document.getElementById('dashboard-dist-toggle');
        if (!toggleWrap) return;

        toggleWrap.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-dist-mode]');
            if (!btn) return;
            const nextMode = btn.getAttribute('data-dist-mode');
            if (!nextMode || nextMode === this.distMode) return;
            this.distMode = nextMode;
            if (this.lastDashboardData) {
                this.renderDistributionCard(this.lastDashboardData);
            }
        });
    },

    bindKpiNavigation() {
        if (this.kpiEventsBound) return;
        this.kpiEventsBound = true;

        const grid = document.querySelector('#view-dashboard .stats-grid');
        if (!grid) return;

        const handleAction = (card) => {
            const target = card?.getAttribute('data-kpi-nav');
            if (target) this.navigateFromKpi(target);
        };

        grid.addEventListener('click', (e) => {
            const card = e.target.closest('.stat-card-clickable[data-kpi-nav]');
            if (card) handleAction(card);
        });

        grid.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            const card = e.target.closest('.stat-card-clickable[data-kpi-nav]');
            if (!card) return;
            e.preventDefault();
            handleAction(card);
        });
    },

    navigateFromKpi(target) {
        const setAlunoFilters = ({ status = 'todos', menor = 'todos' } = {}) => {
            const searchEl = document.getElementById('search-aluno');
            const statusEl = document.getElementById('filter-status');
            const modEl = document.getElementById('filter-modalidade');
            const menorEl = document.getElementById('filter-menor');
            if (searchEl) searchEl.value = '';
            if (statusEl) statusEl.value = status;
            if (modEl) modEl.value = 'todas';
            if (menorEl) menorEl.value = menor;
            document.getElementById('nav-alunos')?.click();
        };

        const setFinanceiroFilter = (statusFatura) => {
            if (window.AuthModule && !AuthModule.can('manage_financeiro')) {
                UI.showToast('Acesso restrito: seu perfil não possui acesso ao módulo financeiro.', 'warning');
                return;
            }
            const statusEl = document.getElementById('filtro-fatura-status');
            if (statusEl) statusEl.value = statusFatura;
            document.getElementById('nav-financeiro')?.click();
        };

        switch (target) {
            case 'alunos-todos':
                setAlunoFilters({ status: 'todos', menor: 'todos' });
                break;
            case 'alunos-ativos':
                setAlunoFilters({ status: 'ativo', menor: 'todos' });
                break;
            case 'alunos-menores':
                setAlunoFilters({ status: 'todos', menor: 'sim' });
                break;
            case 'checkins':
                document.getElementById('nav-checkins')?.click();
                break;
            case 'financeiro-atrasado':
                setFinanceiroFilter('atrasado');
                break;
            case 'financeiro-pago':
                setFinanceiroFilter('pago');
                break;
            default:
                break;
        }
    },

    buildWeekSeries(rawSeries) {
        const list = Array.isArray(rawSeries) ? rawSeries : [];
        if (list.length >= 7) return list.slice(-7);

        const byDia = new Map();
        for (const item of list) {
            if (item?.dia) byDia.set(String(item.dia), Number(item.total) || 0);
        }

        const series = [];
        const hoje = new Date();
        for (let offset = 6; offset >= 0; offset--) {
            const d = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() - offset);
            const dd = String(d.getDate()).padStart(2, '0');
            const mm = String(d.getMonth() + 1).padStart(2, '0');
            const dia = `${dd}/${mm}`;
            series.push({ dia, total: byDia.get(dia) || 0 });
        }
        return series;
    },

    async loadDashboard() {
        try {
            const res = await API.get('/dashboard/stats');
            const data = res.data;
            this.renderStats(data);
        } catch (err) {
            console.error('Erro ao carregar dashboard:', err);
        }
    },

    renderStats(data) {
        this.lastDashboardData = data;
        const { alunos, presencas, financeiro, modalidades, frequencia_semanal, top_assiduos, pendencias } = data;

        // KPI Cards
        const totalAlunosNum = Number(alunos.total_alunos || 0);
        document.getElementById('stat-total-alunos').textContent = totalAlunosNum;
        const sidebarTotalAlunos = document.getElementById('total-alunos-count');
        if (sidebarTotalAlunos) {
            sidebarTotalAlunos.textContent = totalAlunosNum;
            sidebarTotalAlunos.title = `${totalAlunosNum} ${totalAlunosNum === 1 ? 'aluno cadastrado' : 'alunos cadastrados'} na base`;
        }

        const inadimplentesNum = Number(pendencias?.financeiro_inadimplentes ?? financeiro?.alunos_inadimplentes ?? 0);
        const alunosAVencerNum = Number(financeiro?.alunos_a_vencer || 0);
        const valorAVencerMes = Number(financeiro?.valor_a_vencer_mes || 0);
        const receitaMesVal = Number(financeiro?.receita_mes || 0);

        const sidebarFinPendentes = document.getElementById('total-financeiro-pendentes-count');
        if (sidebarFinPendentes) {
            const podeVerFinanceiro = !window.AuthModule || AuthModule.can('manage_financeiro');
            if (podeVerFinanceiro && inadimplentesNum > 0) {
                const finTitle = `${inadimplentesNum} ${inadimplentesNum === 1 ? 'aluno com mensalidade em atraso' : 'alunos com mensalidade em atraso'}`;
                sidebarFinPendentes.textContent = String(inadimplentesNum);
                sidebarFinPendentes.title = finTitle;
                sidebarFinPendentes.setAttribute('aria-label', finTitle);
                sidebarFinPendentes.style.display = 'inline-flex';
            } else {
                sidebarFinPendentes.style.display = 'none';
            }
        }

        if (pendencias && pendencias.missoes_aguardando_validacao !== undefined) {
            const totalMissoesPend = Number(pendencias.missoes_aguardando_validacao || 0);
            if (window.MissoesModule && typeof MissoesModule.updateBadgeCount === 'function') {
                MissoesModule.updateBadgeCount(totalMissoesPend);
            } else {
                const navMissoes = document.getElementById('total-missoes-pendentes-count');
                if (navMissoes) {
                    navMissoes.textContent = String(totalMissoesPend);
                    navMissoes.style.display = totalMissoesPend > 0 ? 'inline-flex' : 'none';
                }
            }
        }

        document.getElementById('stat-alunos-ativos').textContent = alunos.ativos || 0;
        document.getElementById('stat-checkins-hoje').textContent = presencas.checkins_hoje || 0;
        document.getElementById('stat-menores').textContent = alunos.menores_idade || 0;
        document.getElementById('stat-inadimplentes').textContent = inadimplentesNum;
        document.getElementById('stat-receita').textContent = UI.formatCurrency(receitaMesVal);

        // Subtítulo e ícone semânticos diferenciando Vencidos vs A vencer vs Em dia
        const inadMetaEl = document.getElementById('stat-inadimplentes-meta');
        const inadIconEl = document.getElementById('stat-inadimplentes-icon');
        const alertCircleSvg = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>';
        const checkCircleSvg = '<svg viewBox="0 0 24 24"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" /></svg>';
        if (inadMetaEl) {
            if (inadimplentesNum > 0) {
                inadMetaEl.className = 'danger';
                inadMetaEl.textContent = alunosAVencerNum > 0
                    ? `${inadimplentesNum} vencido(s) • ${alunosAVencerNum} a vencer`
                    : `${inadimplentesNum} com fatura vencida`;
            } else if (alunosAVencerNum > 0) {
                inadMetaEl.className = 'warning';
                inadMetaEl.textContent = `0 vencidos • ${alunosAVencerNum} a vencer`;
            } else {
                inadMetaEl.className = 'positive';
                inadMetaEl.textContent = '0 vencidos • tudo em dia';
            }
        }
        if (inadIconEl) {
            if (inadimplentesNum > 0) {
                inadIconEl.style.background = 'rgba(239, 68, 68, 0.15)';
                inadIconEl.style.color = '#ef4444';
                inadIconEl.innerHTML = alertCircleSvg;
            } else if (alunosAVencerNum > 0) {
                inadIconEl.style.background = 'rgba(245, 158, 11, 0.15)';
                inadIconEl.style.color = '#f59e0b';
                inadIconEl.innerHTML = alertCircleSvg;
            } else {
                inadIconEl.style.background = 'rgba(16, 185, 129, 0.15)';
                inadIconEl.style.color = '#10b981';
                inadIconEl.innerHTML = checkCircleSvg;
            }
        }

        const recMetaEl = document.getElementById('stat-receita-meta');
        if (recMetaEl) {
            if (valorAVencerMes > 0) {
                recMetaEl.textContent = `Pago no mês • + ${UI.formatCurrency(valorAVencerMes)} a vencer`;
            } else if (financeiro?.competencia_atual) {
                const [yr, mo] = String(financeiro.competencia_atual).split('-');
                recMetaEl.textContent = `Arrecadado em ${mo}/${yr}`;
            } else {
                recMetaEl.textContent = 'Arrecadado na competência';
            }
        }

        // Gráfico de frequência semanal (escala proporcional com folga acima do pico real para nunca parecer travada em 10)
        const freqContainer = document.getElementById('dashboard-frequencia-bars');
        const freqSubEl = document.getElementById('dashboard-frequencia-sub');
        if (freqContainer) {
            const series = this.buildWeekSeries(frequencia_semanal);
            const maxVal = Math.max(...series.map(f => Number(f.total) || 0), 0);
            const maxRef = maxVal > 0 ? Math.max(Math.ceil(maxVal * 1.15), 10) : 10;
            const totalSemanaSoma = series.reduce((acc, item) => acc + (Number(item.total) || 0), 0);

            if (freqSubEl) {
                freqSubEl.textContent = `${totalSemanaSoma} check-ins nos últimos 7 dias`;
            }

            freqContainer.innerHTML = series.map((f, idx) => {
                const total = Number(f.total) || 0;
                const isToday = idx === series.length - 1;
                const pct = total > 0 ? Math.max(Math.round((total / maxRef) * 100), 6) : 0;
                const valColor = total > 0 ? 'var(--primary-light)' : (isToday ? '#38bdf8' : '#94a3b8');
                const trackStateClass = total === 0
                    ? (isToday ? ' is-today-empty' : ' is-zero-past')
                    : '';
                const tooltipTitle = isToday
                    ? (total === 0
                        ? `${f.dia} (Hoje): 0 check-ins até o momento — dia em andamento`
                        : `${f.dia} (Hoje): ${total} ${total === 1 ? 'check-in aprovado' : 'check-ins aprovados'} — dia em andamento`)
                    : (total === 0
                        ? `${f.dia}: Sem check-ins registrados`
                        : `${f.dia}: ${total} ${total === 1 ? 'check-in aprovado' : 'check-ins aprovados'}`);
                const dayTagHtml = isToday
                    ? '<span class="freq-day-tag is-today">Hoje</span>'
                    : (total === 0
                        ? '<span class="freq-day-tag"><span class="freq-tag-full">Sem check-ins</span><span class="freq-tag-short">—</span></span>'
                        : '<span class="freq-day-tag" aria-hidden="true">&nbsp;</span>');
                return `
                    <div title="${UI.escapeHtml(tooltipTitle)}"
                         style="display: flex; flex-direction: column; align-items: center; flex: 1; min-width: 0; gap: 6px;">
                        <span style="font-size: 11.5px; font-weight: 700; color: ${valColor};">${total}</span>
                        <div class="freq-bar-track${trackStateClass}">
                            <div style="width: 100%; height: ${pct}%; background: linear-gradient(180deg, var(--primary-light) 0%, var(--primary) 100%); border-radius: 4px 4px 0 0; transition: height 0.5s ease;"></div>
                        </div>
                        <span style="font-size: 11px; color: ${isToday ? '#e0f2fe' : '#cbd5e1'}; font-weight: ${isToday ? '700' : '500'}; white-space: nowrap;">${UI.escapeHtml(f.dia)}</span>
                        ${dayTagHtml}
                    </div>
                `;
            }).join('');
        }

        // Top Assíduos (numeração sequencial limpa #1..#5 sem pular posição + Nome padronizado)
        const topContainer = document.getElementById('dashboard-top-assiduos');
        if (topContainer && top_assiduos) {
            if (top_assiduos.length === 0) {
                topContainer.innerHTML = `<div style="color: #94a3b8; font-size: 13px; padding: 12px 0;">Nenhum treino registrado nos últimos 30 dias.</div>`;
            } else {
                let prevTreinos = null;

                topContainer.innerHTML = top_assiduos.map((a, idx) => {
                    const treinos = Number(a.total_treinos) || 0;
                    const isTie = idx > 0 && treinos === prevTreinos;
                    prevTreinos = treinos;
                    const rankPos = idx + 1;

                    const nameInfo = this.formatShortDisplayName(a.nome_completo);
                    const fallbackAvatar = 'https://ui-avatars.com/api/?name=' + encodeURIComponent(nameInfo.shortName || 'Aluno');
                    const safeAvatar = UI.sanitizeUrl(a.foto_perfil_url, fallbackAvatar);
                    const treinoLabel = `${treinos} ${treinos === 1 ? 'treino' : 'treinos'}`;

                    return `
                        <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 0; border-bottom: 1px solid var(--border-color);">
                            <div style="display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1;">
                                <span style="font-family: var(--font-heading); font-weight: 800; font-size: 14px; min-width: 24px; color: ${rankPos === 1 ? 'var(--accent)' : '#cbd5e1'}; flex-shrink: 0;"
                                      title="${isTie ? 'Empatado em número de treinos' : `${rankPos}º lugar`}">#${rankPos}</span>
                                <img src="${safeAvatar}"
                                     alt="${UI.escapeHtml(nameInfo.shortName)}"
                                     style="width: 32px; height: 32px; border-radius: 50%; object-fit: cover; flex-shrink: 0;">
                                <span style="font-weight: 600; font-size: 13px; color: #f8fafc; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;"
                                      title="${UI.escapeHtml(nameInfo.fullFormatted)}">${UI.escapeHtml(nameInfo.shortName)}</span>
                            </div>
                            <div style="display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0;">
                                ${isTie ? `<span style="font-size: 10px; font-weight: 700; color: #94a3b8; background: rgba(148,163,184,0.14); padding: 1px 5px; border-radius: 999px;" title="Empate no total de treinos">empate</span>` : ''}
                                <span style="font-weight: 700; color: var(--primary-light); font-size: 13px; white-space: nowrap;">${treinoLabel}</span>
                            </div>
                        </div>
                    `;
                }).join('');
            }
        }

        // Card de Distribuição (modalidades quando > 1, ou visão gerencial por Graduação/Horário quando modalidade única)
        this.renderDistributionCard(data);
    },

    resolveGraduationPaint(grad) {
        const sanitize = (val, fb) => (window.UI && typeof UI.sanitizeColor === 'function' ? UI.sanitizeColor(val, fb) : (val || fb));
        const primary = sanitize(grad?.cor_hex_primaria, '#38bdf8');
        const rawSec = grad?.cor_hex_secundaria ? sanitize(grad.cor_hex_secundaria, '') : '';
        const nome = String(grad?.nome || '');

        const colorMap = {
            branc: '#ffffff',
            amarel: '#eab308',
            vermelh: '#ef4444',
            laranj: '#f97316',
            verde: '#22c55e',
            azul: '#3b82f6',
            marrom: '#78350f',
            pret: '#0f172a',
            rox: '#a855f7',
            cinz: '#64748b'
        };
        const inferHex = (word) => {
            const lower = String(word || '').toLowerCase();
            for (const [prefix, hex] of Object.entries(colorMap)) {
                if (lower.startsWith(prefix)) return hex;
            }
            return '';
        };

        const bicolorMatch = nome.match(/\b(branc[oa]|amarel[oa]|vermelh[oa]|laranja|verde|azul|marrom|pret[oa]|rox[oa]|cinza)\s*(?:e|\/|\+)\s*(branc[oa]|amarel[oa]|vermelh[oa]|laranja|verde|azul|marrom|pret[oa]|rox[oa]|cinza)\b/i);
        let secondary = '';
        if (bicolorMatch) {
            const inferred = inferHex(bicolorMatch[2]);
            secondary = (rawSec && rawSec.toLowerCase() !== primary.toLowerCase()) ? rawSec : inferred;
        } else if (rawSec && ['#ffffff', '#f8fafc', '#f1f5f9'].includes(rawSec.toLowerCase()) && rawSec.toLowerCase() !== primary.toLowerCase()) {
            secondary = rawSec;
        }

        const isBicolor = Boolean(secondary && secondary.toLowerCase() !== primary.toLowerCase());
        if (isBicolor) {
            return {
                isBicolor: true,
                primary,
                secondary,
                swatchBg: `linear-gradient(135deg, ${primary} 0% 50%, ${secondary} 50% 100%)`,
                barBg: `linear-gradient(180deg, ${primary} 0% 50%, ${secondary} 50% 100%)`
            };
        }
        return {
            isBicolor: false,
            primary,
            secondary: primary,
            swatchBg: primary,
            barBg: primary
        };
    },

    renderDistributionCard(data) {
        const modContainer = document.getElementById('dashboard-modalidades-list');
        if (!modContainer || !data) return;

        const tituloEl = document.getElementById('dashboard-dist-titulo');
        const subEl = document.getElementById('dashboard-dist-sub');
        const toggleEl = document.getElementById('dashboard-dist-toggle');

        const alunos = data.alunos || {};
        const modalidades = Array.isArray(data.modalidades) ? data.modalidades : [];
        const graduacoesDist = Array.isArray(data.graduacoes_dist) ? data.graduacoes_dist : [];
        const horariosDist = Array.isArray(data.horarios_dist) ? data.horarios_dist : [];
        const baseAtivos = Math.max(Number(alunos.ativos) || 1, 1);

        // Quando há múltiplas modalidades ativas, exibe comparativo entre elas com denominador = alunos ativos
        if (modalidades.length > 1) {
            if (tituloEl) tituloEl.textContent = 'Distribuição de Alunos por Modalidade';
            if (subEl) subEl.textContent = `Base de ${baseAtivos} alunos ativos (atletas podem praticar mais de uma modalidade)`;
            if (toggleEl) toggleEl.style.display = 'none';

            modContainer.innerHTML = modalidades.map(m => {
                const totalMod = Number(m.total_alunos) || 0;
                const pct = Math.min(Math.round((totalMod / baseAtivos) * 100), 100);
                const labelMod = `${totalMod} ${totalMod === 1 ? 'aluno ativo' : 'alunos ativos'} (${pct}%)`;
                return `
                    <div style="margin-bottom: 14px;">
                        <div style="display: flex; justify-content: space-between; font-size: 13px; font-weight: 600; margin-bottom: 4px; gap: 8px;">
                            <span style="color: #f8fafc;">${UI.escapeHtml(m.nome)}</span>
                            <span style="color: var(--primary-light); white-space: nowrap;">${labelMod}</span>
                        </div>
                        <div style="width: 100%; height: 8px; background: var(--bg-input); border-radius: 4px; overflow: hidden;">
                            <div style="width: ${pct}%; height: 100%; background: linear-gradient(90deg, var(--primary) 0%, var(--primary-light) 100%);"></div>
                        </div>
                    </div>
                `;
            }).join('');
            return;
        }

        // Modalidade única: transforma o bloco em distribuição por Graduação (Prajied) ou Horário / Turma
        const unicaMod = modalidades[0] || null;
        const modNome = unicaMod ? unicaMod.nome : 'Academia';
        const modTotal = unicaMod ? (Number(unicaMod.total_alunos) || 0) : baseAtivos;
        const modPct = Math.min(Math.round((modTotal / baseAtivos) * 100), 100);

        const canShowToggle = graduacoesDist.length > 0 && horariosDist.length > 0;
        if (toggleEl) {
            toggleEl.style.display = canShowToggle ? 'inline-flex' : 'none';
            toggleEl.querySelectorAll('button[data-dist-mode]').forEach((btn) => {
                btn.classList.toggle('active', btn.getAttribute('data-dist-mode') === this.distMode);
            });
        }

        const activeMode = (this.distMode === 'horarios' && horariosDist.length > 0) || graduacoesDist.length === 0
            ? 'horarios'
            : 'graduacoes';

        if (activeMode === 'horarios') {
            if (tituloEl) tituloEl.textContent = `Presenças por Horário de Aula — ${modNome}`;
            if (subEl) subEl.textContent = `${modTotal} de ${baseAtivos} alunos ativos (${modPct}%) em ${modNome} • Check-ins dos últimos 30 dias agrupados por horário cadastrado`;

            if (horariosDist.length === 0) {
                modContainer.innerHTML = `<div style="color: #94a3b8; font-size: 13px;">Nenhum check-in registrado nos últimos 30 dias.</div>`;
                return;
            }

            const maxCheckins = Math.max(...horariosDist.map(h => Number(h.total_checkins) || 0), 1);
            modContainer.innerHTML = horariosDist.map((h) => {
                const tot = Number(h.total_checkins) || 0;
                const unicos = Number(h.alunos_unicos) || 0;
                const isAvulsoGrupo = Boolean(h.is_avulso_agrupado);
                const pctWidth = tot > 0 ? Math.max(Math.round((tot / maxCheckins) * 100), 6) : 0;
                const labelTxt = tot > 0
                    ? `${tot} ${tot === 1 ? 'presença' : 'presenças'} • ${unicos} ${unicos === 1 ? 'aluno' : 'alunos'}`
                    : '0 presenças';
                const diasBadge = h.dias_semana
                    ? `<span style="font-size: 10.5px; color: #94a3b8; background: rgba(148,163,184,0.12); padding: 1px 6px; border-radius: 999px; font-weight: 600;">${UI.escapeHtml(h.dias_semana)}</span>`
                    : (isAvulsoGrupo
                        ? `<span style="font-size: 10.5px; color: #fbbf24; background: rgba(245,158,11,0.14); padding: 1px 6px; border-radius: 999px; font-weight: 600;">Avulso / Particular</span>`
                        : '');
                const barGradient = isAvulsoGrupo
                    ? 'linear-gradient(90deg, #d97706 0%, #fbbf24 100%)'
                    : 'linear-gradient(90deg, var(--primary) 0%, var(--primary-light) 100%)';
                const rowStyle = isAvulsoGrupo
                    ? 'margin-top: 14px; padding-top: 10px; border-top: 1px dashed rgba(148,163,184,0.25); margin-bottom: 4px;'
                    : 'margin-bottom: 12px;';

                return `
                    <div style="${rowStyle}">
                        <div style="display: flex; justify-content: space-between; align-items: center; font-size: 13px; font-weight: 600; margin-bottom: 4px; gap: 8px;">
                            <span style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; color: ${isAvulsoGrupo ? '#fde68a' : '#f8fafc'}; min-width: 0;">
                                <span>${UI.escapeHtml(h.label)}</span>
                                ${diasBadge}
                            </span>
                            <span style="color: ${tot > 0 ? (isAvulsoGrupo ? '#fbbf24' : 'var(--primary-light)') : '#94a3b8'}; white-space: nowrap;">${labelTxt}</span>
                        </div>
                        <div style="width: 100%; height: 8px; background: var(--bg-input); border-radius: 4px; overflow: hidden;">
                            <div style="width: ${pctWidth}%; height: 100%; background: ${barGradient};"></div>
                        </div>
                    </div>
                `;
            }).join('');
            return;
        }

        // Modo Graduações (Prajied)
        if (tituloEl) tituloEl.textContent = `Distribuição por Graduação (Prajied) — ${modNome}`;
        if (subEl) subEl.textContent = `${modTotal} de ${baseAtivos} alunos ativos (${modPct}%) em ${modNome}`;

        const gradRows = [...graduacoesDist];
        const totalGraduados = gradRows.reduce((acc, g) => acc + (Number(g.total_alunos) || 0), 0);
        if (baseAtivos > totalGraduados) {
            gradRows.push({
                id: 'sem-graduacao',
                nome: 'Sem graduação registrada',
                cor_hex_primaria: '#64748b',
                total_alunos: baseAtivos - totalGraduados
            });
        }

        modContainer.innerHTML = gradRows.map((g) => {
            const totalG = Number(g.total_alunos) || 0;
            const pct = Math.min(Math.round((totalG / baseAtivos) * 100), 100);
            const paint = this.resolveGraduationPaint(g);
            const labelG = `${totalG} ${totalG === 1 ? 'aluno' : 'alunos'} (${pct}%)`;
            return `
                <div style="min-width: 0;">
                    <div style="display: flex; justify-content: space-between; align-items: center; font-size: 13px; font-weight: 600; margin-bottom: 6px; gap: 8px;">
                        <span style="display: inline-flex; align-items: center; gap: 8px; color: #f8fafc; min-width: 0;">
                            <span style="width: 12px; height: 12px; border-radius: 3px; background: ${paint.swatchBg}; border: 1px solid rgba(255,255,255,0.38); flex-shrink: 0;"></span>
                            <span style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${UI.escapeHtml(g.nome)}</span>
                        </span>
                        <span style="color: #e2e8f0; white-space: nowrap;">${labelG}</span>
                    </div>
                    <div class="dashboard-grad-bar-track">
                        <div style="width: ${pct}%; height: 100%; background: ${paint.barBg};"></div>
                    </div>
                </div>
            `;
        }).join('');
    }
};

window.DashboardModule = DashboardModule;
