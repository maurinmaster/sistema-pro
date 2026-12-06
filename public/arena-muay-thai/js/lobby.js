(() => {
  const { Sound8Bit } = window.ArenaSound || { Sound8Bit: { muted: false, startSarama: () => {}, stopSarama: () => {} } };
  const { drawPixelFighter } = window.ArenaSprites || { drawPixelFighter: () => {} };

  const escapeHtml = (str) => {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };

  const sanitizePhotoUrl = (url) => {
    if (typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (!trimmed || trimmed.length > 500 || /[\s"'<>]/.test(trimmed)) return '';
    if (trimmed.startsWith('/uploads/') && !trimmed.includes('..') && !trimmed.includes('//')) {
      return trimmed;
    }
    if (/^https:\/\/[^\s"'<>]+$/i.test(trimmed)) {
      return trimmed;
    }
    return '';
  };

  const sanitizeColor = (color, fallback = '#38bdf8') => {
    const val = String(color || '').trim();
    return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(val) ? val : fallback;
  };

  const getInitials = (name) => {
    const parts = String(name || 'AT').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return 'AT';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  };

  const renderAvatarHtml = (fotoUrl, nome, prajiedCor, small = false) => {
    const safeUrl = sanitizePhotoUrl(fotoUrl);
    const borderCol = sanitizeColor(prajiedCor, '#38bdf8');
    const initials = escapeHtml(getInitials(nome));
    const sizeCls = small ? 'fighter-avatar sm' : 'fighter-avatar';
    const imgTag = safeUrl
      ? `<img class="fighter-avatar-img" src="${escapeHtml(safeUrl)}" alt="${escapeHtml(nome || 'Atleta')}" loading="lazy" />`
      : '';
    return `<div class="${sizeCls}" style="border-color:${borderCol};"><span class="fighter-avatar-fallback">${initials}</span>${imgTag}</div>`;
  };

  const getAuthToken = () => {
    return localStorage.getItem('auth_token') || localStorage.getItem('kaizen_token') || localStorage.getItem('token') || '';
  };

  const urlParams = new URLSearchParams(window.location.search);
  const queryAlunoId = urlParams.get('aluno_id');
  const buildGuideUrl = (hash = '') => {
    const base = queryAlunoId ? `/arena-muay-thai/guia.html?aluno_id=${encodeURIComponent(queryAlunoId)}` : '/arena-muay-thai/guia.html';
    return hash ? `${base}#${String(hash).replace(/^#/, '')}` : base;
  };
  const guideHeaderBtn = document.getElementById('btnOpenArenaGuide');
  if (guideHeaderBtn) guideHeaderBtn.href = buildGuideUrl();

  const buildApiUrl = (path) => {
    if (!queryAlunoId) return path;
    const sep = path.includes('?') ? '&' : '?';
    return `${path}${sep}aluno_id=${encodeURIComponent(queryAlunoId)}`;
  };

  const apiRequest = async (path, options = {}) => {
    const token = getAuthToken();
    const headers = { ...(options.headers || {}) };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const res = await fetch(buildApiUrl(path), { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) {
      throw new Error(data.error || `Erro HTTP ${res.status}`);
    }
    return data;
  };

  let lobbyData = null;
  let activeLobbyTab = 'desafiar';
  let activeMatch = null;
  let lastOpponentUsed = null;
  let engineCtrl = null;

  const screens = {
    lobby: document.getElementById('screen-lobby'),
    vs: document.getElementById('screen-vs'),
    fight: document.getElementById('screen-fight'),
    result: document.getElementById('screen-result')
  };

  function showScreen(name) {
    if (name !== 'fight' && engineCtrl) engineCtrl.resetControls();
    document.body.classList.toggle('is-fighting', name === 'fight');
    Object.entries(screens).forEach(([key, el]) => {
      if (el) el.classList.toggle('active', key === name);
    });
  }

  const PILLAR_UI = [
    { key: 'forca', sigla: 'FOR', cor: '#f97316' },
    { key: 'agilidade', sigla: 'AGI', cor: '#22c55e' },
    { key: 'destreza', sigla: 'DES', cor: '#a855f7' },
    { key: 'vitalidade', sigla: 'VIT', cor: '#ef4444' },
    { key: 'inteligencia', sigla: 'INT', cor: '#38bdf8' }
  ];

  function renderPillarBars(pilares) {
    return PILLAR_UI.map(p => {
      const val = Number(pilares?.[p.key] ?? 1);
      const pct = Math.min(100, Math.round((val / 20) * 100));
      return `
        <div class="stat-bar-row">
          <span class="stat-sigla" style="color:${p.cor}">${p.sigla}</span>
          <div class="stat-track"><div class="stat-fill" style="width:${pct}%;background:${p.cor};"></div></div>
          <span class="stat-val">${val.toFixed(1)}</span>
        </div>
      `;
    }).join('');
  }

  async function loadLobby() {
    const loadCard = document.getElementById('lobbyLoadingCard');
    const mainEl = document.getElementById('lobbyMainContent');
    if (loadCard) { loadCard.style.display = 'block'; loadCard.textContent = 'Carregando ficha do lutador e adversários...'; }
    if (mainEl) mainEl.style.display = 'none';

    try {
      const res = await apiRequest('/api/aluno/arena/lobby');
      lobbyData = res.data;

      if (!lobbyData || !lobbyData.arena_ativo) {
        if (loadCard) {
          loadCard.innerHTML = '<strong>Arena temporariamente desativada</strong><p style="color:#94a3b8;font-size:13px;">A administração desabilitou a Arena no momento. Volte depois dos treinos!</p>';
        }
        return;
      }

      if (loadCard) loadCard.style.display = 'none';
      if (mainEl) mainEl.style.display = 'grid';

      renderLobby();
    } catch (err) {
      if (loadCard) {
        loadCard.innerHTML = `<strong style="color:#fca5a5;">Erro ao abrir Arena</strong><p style="color:#94a3b8;font-size:13px;">${escapeHtml(err.message)}</p>`;
      }
    }
  }

  function renderLobby() {
    if (!lobbyData) return;
    const p = lobbyData.player;
    const q = lobbyData.quota || { lutas_hoje: 0, limite_diario: 10, restantes_hoje: 10 };
    document.getElementById('quotaBadge').textContent = `Lutas hoje: ${q.lutas_hoje}/${q.limite_diario}`;
    document.getElementById('playerNameLabel').textContent = p.nome_curto;
    document.getElementById('playerBeltLabel').textContent = p.prajied_nome;
    document.getElementById('playerRankTag').textContent = `Rank ${p.rank} • ${p.rank_titulo}`;
    document.getElementById('playerArchetypeBox').innerHTML = `Arquétipo: <strong style="color:${escapeHtml(p.arquetipo?.cor || '#38bdf8')}">${escapeHtml(p.arquetipo?.titulo || 'Equilibrado')}</strong>`;
    document.getElementById('playerSpecialBox').innerHTML = `Especial: <strong style="color:${escapeHtml(p.especial_assinatura?.cor || '#ffe34d')}">${escapeHtml(p.especial_assinatura?.nome || 'Golpe do Tigre')}</strong>`;
    document.getElementById('playerRitmoBox').innerHTML = p.em_ritmo_treino
      ? `<span class="ritmo-badge">${escapeHtml(p.bonus_ritmo_label || '🔥 Em Ritmo de Treino (+5% Fôlego)')}</span>`
      : `<span style="font-size:11px;color:#94a3b8;">Treine presencialmente (check-in nos últimos 2 dias) para ganhar +5% fôlego!</span>`;
    document.getElementById('playerPilaresBars').innerHTML = renderPillarBars(p.pilares);

    const cs = p.combat_stats;
    document.getElementById('playerDerivedStats').innerHTML = `
      <div class="derived-chip">HP / Fôlego<strong>${cs.maxHp} HP • ${cs.maxStamina}</strong></div>
      <div class="derived-chip">Dano Base<strong>+${Math.round((cs.damageMult - 1) * 100)}%</strong></div>
      <div class="derived-chip">Vel. / Reflexo<strong>+${Math.round((cs.moveSpeedMult - 1) * 100)}%</strong></div>
      <div class="derived-chip">Parry / Crítico<strong>${cs.parryWindowMs}ms • ${Math.round(cs.critChance * 100)}%</strong></div>
    `;

    const evoBox = document.getElementById('playerEvolutionBonuses');
    if (evoBox) {
      const be = p.bonus_evolucao || {};
      const grad = be.graduacao || {};
      const pres = be.presenca || {};
      const mis = be.missoes || {};
      evoBox.innerHTML = `
        <strong style="color:#ffe34d;display:block;margin-bottom:4px;">🚀 Vantagens Reais Ativas</strong>
        <div>🥋 Graduação: <strong>+${Number(grad.hp_bonus || 0)} HP</strong> • <strong>+${Number(grad.dano_bonus_pct || 0)}% dano</strong> • <strong>+${Number(grad.parry_bonus_ms || 0)}ms Parry</strong></div>
        <div>🔥 Presença (30d: ${Number(pres.checkins_30d || 0)}): <strong>+${Number(pres.stamina_bonus || 0)} Fôlego Máx.</strong>${pres.em_ritmo_treino ? ' • <strong>+5% regen</strong>' : ''}</div>
        <div>🎯 Tarefas Desafio (${Number(mis.concluidas || 0)}): <strong>+${Number(mis.especial_bonus_pct || 0)}% Especial</strong> • <strong>+${Number(mis.crit_bonus_pct || 0)}% Crítico</strong></div>
        <div style="margin-top:5px;"><a href="${escapeHtml(buildGuideUrl('evolucao'))}" style="color:#38bdf8;font-weight:800;text-decoration:none;">Ver como evoluir mais rápido →</a></div>
      `;
    }

    const evalNote = document.getElementById('playerEvalNote');
    evalNote.textContent = p.avaliado_pelo_professor
      ? 'Atributos sincronizados com sua graduação, avaliação RPG do professor, presença e tarefas desafio!'
      : 'Sem Avaliação RPG ainda — ficha inicial de Novato (1/20 em cada atributo) + bônus de graduação/presença/tarefas!';

    const chk = document.getElementById('chkAceitarDesafios');
    if (chk) chk.checked = Boolean(lobbyData.aceitar_desafios);

    const prevCanvas = document.getElementById('playerPreviewCanvas');
    if (prevCanvas) {
      const pctx = prevCanvas.getContext('2d');
      pctx.clearRect(0, 0, 72, 72);
      drawPixelFighter(pctx, { x: 36, y: 62, dir: 1, scale: 1.4, prajiedCor: p.prajied_cor, luvaCor: p.luva_cor, tomPele: p.tom_pele, genero: p.genero, showMongkon: true, emRitmoTreino: p.em_ritmo_treino });
    }

    const revCount = (lobbyData.revanches || []).filter(r => !r.visto).length;
    document.getElementById('revanchesCountBadge').textContent = revCount > 0 ? `(${revCount})` : '';

    const regras = lobbyData.regras || {};
    const sparringBanner = document.getElementById('sparringBanner');
    if (sparringBanner) {
      sparringBanner.style.display = regras.permitir_sparring_ia === false ? 'none' : 'flex';
    }

    const periodoRanking = Number(regras.periodo_ranking_dias || 30);
    const tabRankingBtn = document.getElementById('tabRankingBtn');
    if (tabRankingBtn) {
      tabRankingBtn.textContent = `🏆 Ranking (${periodoRanking}d)`;
    }
    const rankingRuleBanner = document.getElementById('rankingRuleBanner');
    if (rankingRuleBanner) {
      rankingRuleBanner.innerHTML = `⚖️ <strong>Ranking Justo (${periodoRanking} dias):</strong> Vencer lutadores <strong>sem avaliação</strong> (+4 pts) ou <strong>mais fracos</strong> (+6 a +14 pts) vale menos pontos. Desafie atletas avaliados e mais fortes (até <strong>+30 pts</strong>) para subir mais rápido!`;
    }

    const rulesStrip = document.getElementById('arenaRulesStrip');
    if (rulesStrip) {
      const ruleMsgs = [];
      const oppLimit = Number(regras.limite_lutas_por_oponente_dia ?? 1);
      if (oppLimit > 0) {
        ruleMsgs.push(`Máx. ${oppLimit} luta(s)/dia por colega desafiado`);
      } else {
        ruleMsgs.push('Sem limite diário por colega');
      }
      if (Number(regras.exigir_checkin_dias || 0) > 0) {
        if (regras.has_recent_checkin === false) {
          ruleMsgs.push(`⚠️ Requer check-in presencial nos últimos ${Number(regras.exigir_checkin_dias)} dia(s)`);
        } else {
          ruleMsgs.push(`Check-in nos últimos ${Number(regras.exigir_checkin_dias)} dia(s): OK`);
        }
      }
      if (regras.exigir_avaliacao_rpg && !p.avaliado_pelo_professor) {
        ruleMsgs.push('⚠️ PvP exige Avaliação RPG do professor');
      }
      if (regras.permitir_desafiar_sem_avaliacao === false) {
        ruleMsgs.push('Somente colegas com Avaliação RPG no PvP');
      }
      const isAlert = (Number(regras.exigir_checkin_dias || 0) > 0 && regras.has_recent_checkin === false)
        || Boolean(regras.exigir_avaliacao_rpg && !p.avaliado_pelo_professor);
      rulesStrip.className = `arena-rules-strip${isAlert ? ' is-alert' : ''}`;
      rulesStrip.textContent = `📜 Regras da Arena: ${ruleMsgs.join(' • ')}`;
      rulesStrip.style.display = 'block';
    }

    const boss = lobbyData.boss_semanal;
    const bossBanner = document.getElementById('weeklyBossBanner');
    if (bossBanner) {
      if (boss && boss.ativo) {
        bossBanner.style.display = 'flex';
        document.getElementById('weeklyBossTitle').textContent = `👑 ${boss.nome} (Nv.${boss.nivel})`;
        document.getElementById('weeklyBossInfo').textContent = boss.vencido_esta_semana
          ? 'Você já venceu o Desafio da Semana! Pode lutar novamente para treinar.'
          : `Desafio oficial do professor • IA: ${boss.estilo_ia || 'Pressão Tática'}`;
        const winners = Array.isArray(boss.vencedores_semana) ? boss.vencedores_semana : [];
        document.getElementById('weeklyBossWinners').textContent = winners.length > 0
          ? `Vencedores da semana: ${winners.slice(0, 4).map(w => w.nome_curto).join(', ')}`
          : 'Seja o primeiro atleta da academia a vencer o Boss esta semana!';
      } else {
        bossBanner.style.display = 'none';
      }
    }

    renderOpponentsList();
    renderRevanchesList();
    renderRankingList();
  }

  function renderOpponentsList() {
    const listEl = document.getElementById('opponentsList');
    if (!listEl || !lobbyData) return;
    const term = (document.getElementById('opponentSearchInput')?.value || '').trim().toLowerCase();
    const rows = (lobbyData.adversarios || []).filter(a => {
      if (!term) return true;
      return String(a.nome_completo || '').toLowerCase().includes(term)
        || String(a.prajied_nome || '').toLowerCase().includes(term);
    });

    if (rows.length === 0) {
      listEl.innerHTML = `<div style="padding:18px;text-align:center;color:#94a3b8;font-size:13px;">Nenhum colega disponível com esse filtro. Teste o <strong>Sparring IA</strong> acima!</div>`;
      return;
    }

    const oppLimit = Number(lobbyData.regras?.limite_lutas_por_oponente_dia ?? 1);
    listEl.innerHTML = rows.map(a => {
      const pts = Number(a.pontos_se_vencer || 0);
      const rewardCls = pts >= 18 ? 'high' : (pts <= 8 ? 'low' : 'mid');
      const evalLabel = a.avaliado_pelo_professor ? `Rank ${escapeHtml(a.rank)}` : 'Sem avaliação';
      const blocked = a.pode_desafiar_hoje === false;
      let blockLabel = '';
      let btnLabel = '⚔️ Desafiar';
      if (blocked) {
        if (a.codigo_bloqueio === 'limite_por_oponente_dia') {
          blockLabel = `Já lutou hoje (${Number(a.lutas_hoje_contra || 0)}/${oppLimit})`;
          btnLabel = '✅ Já lutou hoje';
        } else if (a.codigo_bloqueio === 'oponente_sem_avaliacao_bloqueado') {
          blockLabel = 'Sem Avaliação RPG';
          btnLabel = '🔒 Bloqueado';
        } else if (a.codigo_bloqueio === 'checkin_obrigatorio') {
          blockLabel = 'Requer check-in';
          btnLabel = '🔒 Check-in';
        } else if (a.codigo_bloqueio === 'exige_avaliacao_rpg') {
          blockLabel = 'Requer Avaliação RPG';
          btnLabel = '🔒 Bloqueado';
        } else {
          blockLabel = 'Limite diário';
          btnLabel = '🔒 Limite';
        }
      }
      return `
      <div class="opponent-row">
        <div class="opponent-left">
          ${renderAvatarHtml(a.foto_url, a.nome_curto || a.nome_completo, a.prajied_cor, false)}
          <div class="opponent-meta">
            <strong>${escapeHtml(a.nome_curto)} ${a.em_ritmo_treino ? '🔥' : ''}</strong>
            <div class="opponent-sub">${escapeHtml(a.prajied_nome)} • ${evalLabel} • IA: ${escapeHtml(a.estilo_ia)}</div>
            <div class="mini-attrs">
              <span class="mini-attr-pill">FOR ${Number(a.pilares.forca).toFixed(0)}</span>
              <span class="mini-attr-pill">AGI ${Number(a.pilares.agilidade).toFixed(0)}</span>
              <span class="mini-attr-pill">DES ${Number(a.pilares.destreza).toFixed(0)}</span>
              <span class="mini-attr-pill">VIT ${Number(a.pilares.vitalidade).toFixed(0)}</span>
              <span class="mini-attr-pill">INT ${Number(a.pilares.inteligencia).toFixed(0)}</span>
              ${pts > 0 ? `<span class="reward-pill ${rewardCls}">🏆 +${pts} pts</span>` : ''}
              ${blocked && blockLabel ? `<span class="blocked-pill">${escapeHtml(blockLabel)}</span>` : ''}
            </div>
          </div>
        </div>
        <button type="button" class="btn-8bit ${blocked ? '' : 'primary'}" data-challenge-id="${Number(a.id)}" ${blocked ? 'disabled' : ''} title="${escapeHtml(a.motivo_bloqueio || 'Desafiar colega')}">${btnLabel}</button>
      </div>
    `;
    }).join('');
  }

  function renderRevanchesList() {
    const listEl = document.getElementById('revanchesList');
    if (!listEl || !lobbyData) return;
    const rows = lobbyData.revanches || [];
    if (rows.length === 0) {
      listEl.innerHTML = `<div style="padding:18px;text-align:center;color:#94a3b8;font-size:13px;">Nenhum colega desafiou seu Lutador Fantasma ainda.</div>`;
      return;
    }
    listEl.innerHTML = rows.map(r => {
      const blocked = r.pode_desafiar_hoje === false;
      const btnLabel = blocked
        ? (r.codigo_bloqueio === 'limite_por_oponente_dia' ? '✅ Já lutou hoje' : '🔒 Bloqueado')
        : '🔥 Revanche';
      return `
      <div class="opponent-row">
        <div class="opponent-left">
          ${renderAvatarHtml(r.desafiante_foto_url, r.desafiante_nome, r.prajied_cor, false)}
          <div class="opponent-meta">
            <strong>${escapeHtml(r.desafiante_nome)} ${r.visto ? '' : '🆕'}</strong>
            <div class="opponent-sub">${escapeHtml(r.prajied_nome)} • Seu fantasma ${r.voce_venceu_fantasma ? 'venceu' : 'perdeu'} (${escapeHtml(r.placar)})</div>
          </div>
        </div>
        <button type="button" class="btn-8bit ${blocked ? '' : 'primary'}" data-challenge-id="${Number(r.desafiante_id)}" ${blocked ? 'disabled' : ''} title="${escapeHtml(r.motivo_bloqueio || 'Pedir revanche')}">${btnLabel}</button>
      </div>
    `;
    }).join('');
  }

  function renderRankingList() {
    const listEl = document.getElementById('rankingList');
    if (!listEl || !lobbyData) return;
    const rows = lobbyData.ranking || [];
    if (rows.length === 0) {
      const dias = Number(lobbyData.regras?.periodo_ranking_dias || 30);
      listEl.innerHTML = `<div style="padding:18px;text-align:center;color:#94a3b8;font-size:13px;">Nenhuma luta entre atletas registrada nos últimos ${dias} dias. Seja o #1!</div>`;
      return;
    }
    listEl.innerHTML = rows.map(r => `
      <div class="opponent-row">
        <div class="opponent-left">
          <span class="pixel-font" style="font-size:24px;color:${r.posicao === 1 ? '#ffe34d' : '#94a3b8'};min-width:28px;">#${Number(r.posicao)}</span>
          ${renderAvatarHtml(r.foto_url, r.nome_curto, r.prajied_cor, true)}
          <div class="opponent-meta">
            <strong>${escapeHtml(r.nome_curto)} ${r.venceu_boss_semana ? '👑' : ''}</strong>
            <div class="opponent-sub">${escapeHtml(r.prajied_nome)}${r.venceu_boss_semana ? ' • Venceu o Boss Semanal' : ''}</div>
          </div>
        </div>
        <div class="ranking-score-col">
          <strong>${Number(r.pontos_ranking || 0)} pts</strong>
          <small>${Number(r.vitorias || 0)}V - ${Number(r.derrotas || 0)}D</small>
        </div>
      </div>
    `).join('');
  }

  async function prepareVsMatch(target) {
    lastOpponentUsed = target;
    try {
      const res = await apiRequest('/api/aluno/arena/iniciar', {
        method: 'POST',
        body: JSON.stringify(target)
      });
      activeMatch = res.data;
      renderVsScreen(activeMatch);
      showScreen('vs');
    } catch (err) {
      alert(err.message || 'Não foi possível iniciar o confronto.');
    }
  }

  function renderVsScreen(match) {
    const { player, opponent, ai_profile } = match;
    document.getElementById('vsPlayerName').textContent = `${player.nome_curto}${player.em_ritmo_treino ? ' 🔥' : ''}`;
    document.getElementById('vsPlayerMeta').textContent = `${player.prajied_nome} • Rank ${player.rank} • ${player.especial_assinatura?.nome || 'Especial'}`;
    document.getElementById('vsOpponentName').textContent = `${opponent.nome_curto}${opponent.is_boss_semanal ? ' 👑' : (opponent.em_ritmo_treino ? ' 🔥' : '')}`;
    document.getElementById('vsOpponentMeta').textContent = `${opponent.prajied_nome} • IA: ${ai_profile.estilo_label}`;

    const c1 = document.getElementById('vsPlayerCanvas').getContext('2d');
    c1.clearRect(0, 0, 96, 96);
    drawPixelFighter(c1, { x: 48, y: 84, dir: 1, scale: 1.9, prajiedCor: player.prajied_cor, luvaCor: player.luva_cor, tomPele: player.tom_pele, genero: player.genero, showMongkon: true, emRitmoTreino: player.em_ritmo_treino });

    const c2 = document.getElementById('vsOpponentCanvas').getContext('2d');
    c2.clearRect(0, 0, 96, 96);
    drawPixelFighter(c2, { x: 48, y: 84, dir: -1, scale: 1.9, prajiedCor: opponent.prajied_cor, luvaCor: opponent.luva_cor, tomPele: opponent.tom_pele, genero: opponent.genero, showMongkon: true, emRitmoTreino: opponent.em_ritmo_treino });

    document.getElementById('vsCompareList').innerHTML = PILLAR_UI.map(p => {
      const pv = Number(player.pilares[p.key] || 0);
      const ov = Number(opponent.pilares[p.key] || 0);
      return `
        <div class="vs-compare-row">
          <span style="text-align:right;color:${pv >= ov ? '#4ade80' : '#cbd5e1'}">${pv.toFixed(1)}</span>
          <div class="stat-track"><div class="stat-fill" style="width:${(pv/20)*100}%;background:${p.cor};float:right;"></div></div>
          <span style="text-align:center;color:${p.cor}">${p.sigla}</span>
          <div class="stat-track"><div class="stat-fill" style="width:${(ov/20)*100}%;background:${p.cor};"></div></div>
          <span style="color:${ov >= pv ? '#fca5a5' : '#cbd5e1'}">${ov.toFixed(1)}</span>
        </div>
      `;
    }).join('');
  }

  async function handleMatchComplete({ match_token, rounds_vencidos, rounds_perdidos, duracao_segundos, venceu, telemetry }) {
    document.getElementById('resultTitle').textContent = venceu ? 'VITÓRIA!' : 'DERROTA!';
    document.getElementById('resultTitle').className = `result-banner ${venceu ? 'win' : 'lose'}`;
    document.getElementById('resultScoreText').textContent = `${rounds_vencidos} x ${rounds_perdidos} (${duracao_segundos}s)`;
    document.getElementById('resParries').textContent = String(telemetry.parries);
    document.getElementById('resChecks').textContent = String(telemetry.checks);
    document.getElementById('resCombos').textContent = String(telemetry.combos);
    document.getElementById('resCounters').textContent = String(telemetry.counters);
    document.getElementById('resDodges').textContent = String(telemetry.dodges);
    document.getElementById('resCrits').textContent = String(telemetry.criticos);
    document.getElementById('resSpecials').textContent = String(telemetry.especiais_usados);
    document.getElementById('resDamage').textContent = String(telemetry.dano_causado);
    document.getElementById('resultBossBanner').style.display = 'none';
    const rankBannerEl = document.getElementById('resultRankingBanner');
    if (rankBannerEl) rankBannerEl.style.display = 'none';
    document.getElementById('resultTrainingTip').textContent = 'Salvando luta e analisando atributos...';
    showScreen('result');

    try {
      const res = await apiRequest('/api/aluno/arena/finalizar', {
        method: 'POST',
        body: JSON.stringify({
          match_token,
          rounds_vencidos,
          rounds_perdidos,
          duracao_segundos,
          parries: telemetry.parries,
          criticos: telemetry.criticos,
          especiais_usados: telemetry.especiais_usados,
          dano_causado: telemetry.dano_causado
        })
      });
      document.getElementById('resultTrainingTip').textContent = res.data?.dica_treino || 'Continue treinando no tatame para elevar seus atributos RPG!';
      if (rankBannerEl && res.data?.motivo_pontuacao) {
        const ptsGanhos = Number(res.data?.pontos_ranking_ganhos || 0);
        rankBannerEl.textContent = ptsGanhos > 0
          ? `🏆 +${ptsGanhos} pts no Ranking — ${res.data.motivo_pontuacao}`
          : `⚖️ ${res.data.motivo_pontuacao}`;
        rankBannerEl.style.display = 'block';
      }
      if (res.data?.boss_vencido_agora) {
        document.getElementById('resultBossBanner').style.display = 'block';
      }
      const guiaBtn = document.getElementById('btnResultOpenGuia');
      if (guiaBtn) {
        const sug = res.data?.wiki_sugestao;
        guiaBtn.href = sug?.secao ? buildGuideUrl(sug.secao) : buildGuideUrl('evolucao');
        guiaBtn.textContent = `📖 ${sug?.titulo || 'Guia da Arena: Combos & Evolução'}`;
      }
    } catch (err) {
      document.getElementById('resultTrainingTip').textContent = err.message || 'Luta encerrada.';
    }
  }

  engineCtrl = window.ArenaEngine.createController({
    showScreen,
    onMatchComplete: handleMatchComplete
  });

  // ---------- Eventos UI ----------
  const syncSoundButtons = () => {
    const label = Sound8Bit.muted ? '🔇 Som: OFF' : '🔊 Som: ON';
    const b1 = document.getElementById('btnSoundToggle');
    const b2 = document.getElementById('btnFightSoundToggle');
    if (b1) b1.textContent = label;
    if (b2) b2.textContent = label;
  };
  document.getElementById('btnSoundToggle').addEventListener('click', () => {
    Sound8Bit.muted = !Sound8Bit.muted;
    if (Sound8Bit.muted) Sound8Bit.stopSarama();
    else if (engineCtrl?.isFighting()) Sound8Bit.startSarama();
    syncSoundButtons();
  });
  document.getElementById('btnFightSoundToggle').addEventListener('click', () => {
    Sound8Bit.muted = !Sound8Bit.muted;
    if (Sound8Bit.muted) Sound8Bit.stopSarama();
    else if (engineCtrl?.isFighting()) Sound8Bit.startSarama();
    syncSoundButtons();
  });
  document.getElementById('btnFightExit').addEventListener('click', () => {
    if (engineCtrl) engineCtrl.stopCombat();
    showScreen('lobby');
  });
  document.getElementById('btnRefreshLobby').addEventListener('click', () => loadLobby());

  document.querySelectorAll('[data-lobby-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      activeLobbyTab = btn.getAttribute('data-lobby-tab');
      document.querySelectorAll('[data-lobby-tab]').forEach(b => b.classList.toggle('active', b === btn));
      document.getElementById('tab-desafiar').style.display = activeLobbyTab === 'desafiar' ? 'block' : 'none';
      document.getElementById('tab-revanches').style.display = activeLobbyTab === 'revanches' ? 'block' : 'none';
      document.getElementById('tab-ranking').style.display = activeLobbyTab === 'ranking' ? 'block' : 'none';
    });
  });

  document.getElementById('opponentSearchInput').addEventListener('input', () => renderOpponentsList());
  document.getElementById('chkAceitarDesafios').addEventListener('change', async (e) => {
    try {
      await apiRequest('/api/aluno/arena/preferencias', {
        method: 'POST',
        body: JSON.stringify({ aceitar_desafios: e.target.checked })
      });
    } catch { /* ignore */ }
  });

  document.getElementById('btnStartSparring').addEventListener('click', () => {
    prepareVsMatch({ oponente_tipo: 'sparring_ia' });
  });
  document.getElementById('btnStartWeeklyBoss').addEventListener('click', () => {
    prepareVsMatch({ oponente_tipo: 'boss_semanal' });
  });

  const delegateChallenge = (e) => {
    const btn = e.target.closest('[data-challenge-id]');
    if (!btn) return;
    const oid = Number(btn.getAttribute('data-challenge-id'));
    if (oid > 0) prepareVsMatch({ oponente_tipo: 'aluno', oponente_id: oid });
  };
  const hideBrokenAvatar = (e) => {
    const target = e.target;
    if (target && target.classList && target.classList.contains('fighter-avatar-img')) {
      target.style.display = 'none';
    }
  };
  document.getElementById('opponentsList').addEventListener('error', hideBrokenAvatar, true);
  document.getElementById('revanchesList').addEventListener('error', hideBrokenAvatar, true);
  document.getElementById('rankingList').addEventListener('error', hideBrokenAvatar, true);

  document.getElementById('opponentsList').addEventListener('click', delegateChallenge);
  document.getElementById('revanchesList').addEventListener('click', delegateChallenge);

  document.getElementById('btnVsBack').addEventListener('click', () => showScreen('lobby'));
  document.getElementById('btnStartFightNow').addEventListener('click', () => {
    if (activeMatch && engineCtrl) engineCtrl.startCombat(activeMatch);
  });
  document.getElementById('btnResultLobby').addEventListener('click', () => { showScreen('lobby'); loadLobby(); });
  document.getElementById('btnResultRematch').addEventListener('click', () => {
    if (lastOpponentUsed) prepareVsMatch(lastOpponentUsed);
    else showScreen('lobby');
  });

  loadLobby();
})();
