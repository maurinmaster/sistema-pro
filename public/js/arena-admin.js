/**
 * PRO COMBATE - Módulo Administrativo da Arena 8-Bit PRO COMBATE
 * Controla ativação, limites diários por aluno e por oponente, regras de fair play,
 * exigência de check-in/avaliação RPG, temporada do ranking e Desafio Semanal (Boss).
 */

const ArenaAdminModule = {
    arenaConfig: null,

    init() {
        this.bindEvents();
    },

    bindEvents() {
        const autoSaveIds = [
            'cfg-arena-ativa',
            'cfg-arena-limite-diario',
            'cfg-arena-limite-oponente',
            'cfg-arena-sparring-ia',
            'cfg-arena-exigir-rpg',
            'cfg-arena-permitir-sem-rpg',
            'cfg-arena-exigir-checkin-dias',
            'cfg-arena-periodo-ranking',
            'cfg-arena-boss-ativo',
            'cfg-arena-boss-nome',
            'cfg-arena-boss-nivel'
        ];

        autoSaveIds.forEach((id) => {
            document.getElementById(id)?.addEventListener('change', () => this.saveArenaConfig());
        });

        document.getElementById('btn-admin-salvar-arena')?.addEventListener('click', () => this.saveArenaConfig());
        document.getElementById('btn-admin-encerrar-temporada')?.addEventListener('click', () => this.encerrarTemporada());

        document.getElementById('btn-admin-abrir-arena')?.addEventListener('click', () => {
            if (this.arenaConfig && !this.arenaConfig.arena_ativo) {
                UI.showToast('Habilite a Arena 8-Bit primeiro para visualizá-la.', 'warning');
                return;
            }
            const url = this.arenaConfig?.url || '/arena-muay-thai/';
            window.open(url, '_blank', 'noopener,noreferrer');
        });
    },

    async loadArenaConfig() {
        try {
            const res = await API.get('/arena/config');
            if (res?.success && res.data) {
                this.arenaConfig = res.data;
                this.renderArenaConfig(res.data);
            }
        } catch (err) {
            console.warn('Aviso ao carregar configurações da Arena 8-Bit:', err.message);
            UI.showToast(err.message || 'Erro ao carregar configurações da Arena 8-Bit.', 'error');
        }
    },

    renderArenaConfig(cfg) {
        if (!cfg) return;
        const chkArena = document.getElementById('cfg-arena-ativa');
        const inputLimit = document.getElementById('cfg-arena-limite-diario');
        const inputLimitOpp = document.getElementById('cfg-arena-limite-oponente');
        const chkSparring = document.getElementById('cfg-arena-sparring-ia');
        const chkExigirRpg = document.getElementById('cfg-arena-exigir-rpg');
        const chkPermitirSemRpg = document.getElementById('cfg-arena-permitir-sem-rpg');
        const inputCheckinDias = document.getElementById('cfg-arena-exigir-checkin-dias');
        const inputPeriodoRanking = document.getElementById('cfg-arena-periodo-ranking');
        const chkBoss = document.getElementById('cfg-arena-boss-ativo');
        const inputBossNome = document.getElementById('cfg-arena-boss-nome');
        const inputBossNivel = document.getElementById('cfg-arena-boss-nivel');

        const badgeEl = document.getElementById('admin-arena-status-badge');
        const infoEl = document.getElementById('admin-arena-stats-info');
        const readonlyNoteEl = document.getElementById('admin-arena-readonly-note');
        const btnSaveEl = document.getElementById('btn-admin-salvar-arena');

        const isAdmin = String(API.getUser()?.cargo || '').toLowerCase() === 'admin';
        const ativo = Boolean(cfg.arena_ativo);
        const limite = Number(cfg.limite_diario_lutas ?? 10);
        const limiteOpp = Number(cfg.limite_lutas_por_oponente_dia ?? 1);
        const sparring = cfg.permitir_sparring_ia !== false;
        const exigirRpg = Boolean(cfg.exigir_avaliacao_rpg);
        const permitirSemRpg = cfg.permitir_desafiar_sem_avaliacao !== false;
        const checkinDias = Number(cfg.exigir_checkin_dias ?? 0);
        const periodoRanking = Number(cfg.periodo_ranking_dias ?? 30);
        const bossAtivo = cfg.boss_ativo !== false;
        const bossNome = String(cfg.boss_nome || 'Mestre Sombra — Desafio da Semana');
        const bossNivel = Number(cfg.boss_nivel ?? 15);
        const totalLutas = Number(cfg.total_lutas || 0);
        const lutasHoje = Number(cfg.lutas_hoje || 0);

        if (chkArena) { chkArena.checked = ativo; chkArena.disabled = !isAdmin; }
        if (inputLimit) { inputLimit.value = String(limite); inputLimit.disabled = !isAdmin || !ativo; }
        if (inputLimitOpp) { inputLimitOpp.value = String(limiteOpp); inputLimitOpp.disabled = !isAdmin || !ativo; }
        if (chkSparring) { chkSparring.checked = sparring; chkSparring.disabled = !isAdmin || !ativo; }
        if (chkExigirRpg) { chkExigirRpg.checked = exigirRpg; chkExigirRpg.disabled = !isAdmin || !ativo; }
        if (chkPermitirSemRpg) { chkPermitirSemRpg.checked = permitirSemRpg; chkPermitirSemRpg.disabled = !isAdmin || !ativo; }
        if (inputCheckinDias) { inputCheckinDias.value = String(checkinDias); inputCheckinDias.disabled = !isAdmin || !ativo; }
        if (inputPeriodoRanking) { inputPeriodoRanking.value = String(periodoRanking); inputPeriodoRanking.disabled = !isAdmin || !ativo; }
        if (chkBoss) { chkBoss.checked = bossAtivo; chkBoss.disabled = !isAdmin || !ativo; }
        if (inputBossNome) { inputBossNome.value = bossNome; inputBossNome.disabled = !isAdmin || !ativo || !bossAtivo; }
        if (inputBossNivel) { inputBossNivel.value = String(bossNivel); inputBossNivel.disabled = !isAdmin || !ativo || !bossAtivo; }

        if (readonlyNoteEl) {
            readonlyNoteEl.style.display = isAdmin ? 'none' : 'block';
        }
        if (btnSaveEl) {
            btnSaveEl.style.display = isAdmin ? 'inline-flex' : 'none';
        }

        if (badgeEl) {
            badgeEl.textContent = ativo ? 'Ativa' : 'Desativada';
            badgeEl.className = `admin-guia-status-pill ${ativo ? 'is-active' : 'is-inactive'}`;
        }
        if (infoEl) {
            const oppText = limiteOpp === 0 ? 'sem limite por colega' : `${limiteOpp} luta(s)/dia por colega`;
            infoEl.textContent = `${totalLutas} luta(s) no histórico (${lutasHoje} hoje) • Limite PvP: ${oppText} • Boss Semanal: ${bossAtivo ? `${bossNome} (Nv.${bossNivel})` : 'Desativado'}`;
        }

        const beltInfoEl = document.getElementById('admin-arena-belt-info');
        if (beltInfoEl) {
            const c = cfg.cinturao?.campeao;
            beltInfoEl.textContent = c
                ? `👑 Cinturão atual: ${c.nome_curto} (${Number(cfg.cinturao?.defesas || 0)} defesa(s))`
                : '👑 Cinturão da Academia vago — aguardando o primeiro vencedor PvP.';
        }

        const btnEndSeason = document.getElementById('btn-admin-encerrar-temporada');
        if (btnEndSeason) {
            btnEndSeason.style.display = isAdmin ? 'inline-flex' : 'none';
        }
        const inputSeason = document.getElementById('cfg-arena-temporada-nome');
        if (inputSeason) {
            inputSeason.disabled = !isAdmin;
        }
        this.renderHallOfFame(cfg.hall_da_fama || []);
    },

    renderHallOfFame(rows = []) {
        const listEl = document.getElementById('admin-arena-hall-list');
        if (!listEl) return;
        if (!Array.isArray(rows) || rows.length === 0) {
            listEl.innerHTML = '<div style="font-size:12px;color:var(--text-muted);">Nenhuma temporada encerrada ainda. Use o botão acima para congelar o pódio atual no Hall da Fama permanente.</div>';
            return;
        }
        listEl.innerHTML = rows.map(h => `
            <div style="padding:8px 12px;border-radius:8px;background:rgba(15,23,42,0.65);border:1px solid rgba(250,204,21,0.28);font-size:12.5px;">
                <strong style="color:#fde047;">🏛️ ${UI.escapeHtml(h.temporada_nome)}</strong>
                <span style="color:var(--text-muted);margin-left:8px;">
                    🥇 ${UI.escapeHtml(h.campeao_nome)} (${Number(h.campeao_pontos || 0)} pts)
                    ${h.vice_nome ? ` • 🥈 ${UI.escapeHtml(h.vice_nome)} (${Number(h.vice_pontos || 0)})` : ''}
                    ${h.terceiro_nome ? ` • 🥉 ${UI.escapeHtml(h.terceiro_nome)} (${Number(h.terceiro_pontos || 0)})` : ''}
                </span>
            </div>
        `).join('');
    },

    async encerrarTemporada() {
        const isAdmin = String(API.getUser()?.cargo || '').toLowerCase() === 'admin';
        if (!isAdmin) {
            UI.showToast('Somente administradores podem encerrar temporadas.', 'warning');
            return;
        }
        const input = document.getElementById('cfg-arena-temporada-nome');
        const temporada_nome = input ? input.value.trim() : '';
        try {
            const res = await API.post('/arena/temporadas/encerrar', { temporada_nome });
            if (!res?.success) {
                throw new Error(res?.error || 'Falha ao encerrar temporada.');
            }
            if (input) input.value = '';
            if (res.data?.hall_da_fama) {
                this.renderHallOfFame(res.data.hall_da_fama);
            }
            UI.showToast(res.message || 'Temporada arquivada no Hall da Fama!', 'success');
        } catch (err) {
            UI.showToast(err.message || 'Erro ao arquivar temporada.', 'error');
        }
    },

    async saveArenaConfig() {
        const chkArena = document.getElementById('cfg-arena-ativa');
        const inputLimit = document.getElementById('cfg-arena-limite-diario');
        if (!chkArena || !inputLimit) return;

        const isAdmin = String(API.getUser()?.cargo || '').toLowerCase() === 'admin';
        if (!isAdmin) {
            UI.showToast('Somente administradores podem alterar as regras da Arena.', 'warning');
            return;
        }

        const inputLimitOpp = document.getElementById('cfg-arena-limite-oponente');
        const chkSparring = document.getElementById('cfg-arena-sparring-ia');
        const chkExigirRpg = document.getElementById('cfg-arena-exigir-rpg');
        const chkPermitirSemRpg = document.getElementById('cfg-arena-permitir-sem-rpg');
        const inputCheckinDias = document.getElementById('cfg-arena-exigir-checkin-dias');
        const inputPeriodoRanking = document.getElementById('cfg-arena-periodo-ranking');
        const chkBoss = document.getElementById('cfg-arena-boss-ativo');
        const inputBossNome = document.getElementById('cfg-arena-boss-nome');
        const inputBossNivel = document.getElementById('cfg-arena-boss-nivel');

        try {
            const res = await API.put('/arena/config', {
                arena_ativo: chkArena.checked,
                limite_diario_lutas: Number(inputLimit.value || 10),
                limite_lutas_por_oponente_dia: inputLimitOpp ? Number(inputLimitOpp.value) : 1,
                permitir_sparring_ia: chkSparring ? chkSparring.checked : true,
                exigir_avaliacao_rpg: chkExigirRpg ? chkExigirRpg.checked : false,
                permitir_desafiar_sem_avaliacao: chkPermitirSemRpg ? chkPermitirSemRpg.checked : true,
                exigir_checkin_dias: inputCheckinDias ? Number(inputCheckinDias.value || 0) : 0,
                periodo_ranking_dias: inputPeriodoRanking ? Number(inputPeriodoRanking.value || 30) : 30,
                boss_ativo: chkBoss ? chkBoss.checked : true,
                boss_nome: inputBossNome ? inputBossNome.value : undefined,
                boss_nivel: inputBossNivel ? Number(inputBossNivel.value || 15) : 15
            });
            if (!res?.success || !res.data) {
                throw new Error(res?.error || 'Falha ao atualizar regras da Arena.');
            }
            this.arenaConfig = res.data;
            this.renderArenaConfig(res.data);
            UI.showToast(res.message || 'Regras da Arena 8-Bit atualizadas!', 'success');
        } catch (err) {
            UI.showToast(err.message || 'Erro ao salvar configuração da Arena.', 'error');
            await this.loadArenaConfig();
        }
    }
};

window.ArenaAdminModule = ArenaAdminModule;
