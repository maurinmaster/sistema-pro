(() => {
  const { Sound8Bit } = window.ArenaSound || {
    Sound8Bit: {
      muted: false,
      startSarama: () => {},
      stopSarama: () => {},
      startRockTheme: () => {},
      stopRockTheme: () => {},
      stopAllMusic: () => {},
      isRockPlaying: () => false,
      init: () => {},
      sfx: () => {}
    }
  };
  const { drawPixelFighter, ChibiFighterRenderer } = window.ArenaSprites || {
    drawPixelFighter: () => {},
    ChibiFighterRenderer: null
  };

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

  const formatShortAiLabel = (raw) => {
    const txt = String(raw || '').toLowerCase();
    if (!txt || txt.includes('equilibrad')) return 'IA: EQUILIBRADA';
    if (txt.includes('press') || txt.includes('clinch')) return 'IA: PRESSÃO';
    if (txt.includes('tátic') || txt.includes('tatic') || txt.includes('contra')) return 'IA: TÁTICA';
    if (txt.includes('veloc') || txt.includes('acelerad') || txt.includes('precis')) return 'IA: VELOZ';
    if (txt.includes('agress')) return 'IA: AGRESSIVA';
    return `IA: ${String(raw).trim().split(/\s+/).slice(0, 2).join(' ').toUpperCase()}`;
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
  const guideTitleBtn = document.getElementById('btnTitleGuide');
  if (guideTitleBtn) guideTitleBtn.href = buildGuideUrl();

  const buildApiUrl = (path) => {
    if (!queryAlunoId) return path;
    const sep = path.includes('?') ? '&' : '?';
    return `${path}${sep}aluno_id=${encodeURIComponent(queryAlunoId)}`;
  };

  const isTransientNetworkError = (err) => {
    if (!err) return false;
    const msg = String(err.message || err || '').toLowerCase();
    return err.name === 'TypeError'
      || msg.includes('failed to fetch')
      || msg.includes('load failed')
      || msg.includes('networkerror')
      || msg.includes('network error')
      || msg.includes('fetch');
  };

  const apiRequest = async (path, options = {}) => {
    const token = getAuthToken();
    const { retryOnNetworkError, headers: rawHeaders, ...fetchRest } = options;
    const headers = { ...(rawHeaders || {}) };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (fetchRest.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';

    const method = String(fetchRest.method || 'GET').toUpperCase();
    const allowRetry = retryOnNetworkError === true || method === 'GET';
    const maxAttempts = allowRetry ? 3 : 1;
    const delaysMs = [700, 1600];

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const res = await fetch(buildApiUrl(path), { ...fetchRest, headers, cache: 'no-store' });
        if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < maxAttempts - 1) {
          await new Promise(r => setTimeout(r, delaysMs[attempt] || 1200));
          continue;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) {
          throw new Error(data.error || `Erro HTTP ${res.status}`);
        }
        return data;
      } catch (err) {
        const transient = isTransientNetworkError(err);
        if (transient && attempt < maxAttempts - 1) {
          await new Promise(r => setTimeout(r, delaysMs[attempt] || 1200));
          continue;
        }
        if (transient) {
          throw new Error('Falha de conexão com o servidor. Verifique sua internet e clique em Tentar Salvar Novamente.');
        }
        throw err;
      }
    }
  };

  let lobbyData = null;
  let activeLobbyTab = 'desafiar';
  let activeMatch = null;
  let lastOpponentUsed = null;
  let towerState = null;
  let pendingSavePayload = null;
  let engineCtrl = null;

  let titleRafId = null;
  let lobbyIdleRafId = null;
  let lobbyIdleLastPaintMs = 0;

  const screens = {
    title: document.getElementById('screen-title'),
    lobby: document.getElementById('screen-lobby'),
    vs: document.getElementById('screen-vs'),
    fight: document.getElementById('screen-fight'),
    result: document.getElementById('screen-result')
  };

  function stopTitleAttractLoop() {
    if (titleRafId) {
      cancelAnimationFrame(titleRafId);
      titleRafId = null;
    }
  }

  function startTitleAttractLoop() {
    const canvas = document.getElementById('titleBgCanvas');
    if (!canvas) return;
    stopTitleAttractLoop();
    const ctx = canvas.getContext('2d');
    const sparks = Array.from({ length: 28 }, (_, i) => ({
      x: ((i * 73) % 960),
      y: ((i * 59) % 540),
      vy: 35 + (i % 5) * 18,
      size: (i % 3) + 2,
      col: i % 2 === 0 ? '#fde047' : '#f97316'
    }));
    const posesL = ['idle', 'jab', 'cross', 'high_kick', 'guard', 'knee'];
    const posesR = ['guard', 'idle', 'kick', 'jab', 'flying_knee', 'idle'];

    const renderFrame = (now) => {
      if (!document.body.classList.contains('is-title')) {
        titleRafId = null;
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const cw = Math.max(320, Math.round(rect.width || window.innerWidth || 960));
      const ch = Math.max(320, Math.round(rect.height || window.innerHeight || 540));
      const viewW = 960;
      const viewH = Math.max(480, Math.min(1100, Math.round(960 * (ch / cw))));
      if (canvas.width !== viewW) canvas.width = viewW;
      if (canvas.height !== viewH) canvas.height = viewH;

      const t = now / 1000;
      const grad = ctx.createLinearGradient(0, 0, 0, viewH);
      grad.addColorStop(0, '#070412');
      grad.addColorStop(0.5, '#1e0b2e');
      grad.addColorStop(1, '#090d16');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, viewW, viewH);

      const floorY = Math.round(viewH * 0.78);
      // Holofotes de show Rock'n'Roll cruzando o ringue
      const sweep1 = Math.sin(t * 1.4) * 140;
      const sweep2 = Math.cos(t * 1.1) * 150;
      ctx.fillStyle = 'rgba(249, 115, 22, 0.14)';
      ctx.beginPath(); ctx.moveTo(viewW * 0.18, 0); ctx.lineTo(viewW * 0.28 + sweep1, floorY); ctx.lineTo(viewW * 0.50 + sweep1, floorY); ctx.fill();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
      ctx.beginPath(); ctx.moveTo(viewW * 0.82, 0); ctx.lineTo(viewW * 0.52 + sweep2, floorY); ctx.lineTo(viewW * 0.74 + sweep2, floorY); ctx.fill();

      // Piso do ringue e cordas
      ctx.fillStyle = '#111827';
      ctx.fillRect(0, floorY, viewW, viewH - floorY);
      ctx.fillStyle = '#334155';
      ctx.fillRect(0, floorY, viewW, 8);
      ctx.fillStyle = '#dc2626'; ctx.fillRect(30, floorY - 125, viewW - 60, 4);
      ctx.fillStyle = '#f8fafc'; ctx.fillRect(30, floorY - 85, viewW - 60, 4);
      ctx.fillStyle = '#facc15'; ctx.fillRect(30, floorY - 45, viewW - 60, 4);

      // Faíscas subindo
      sparks.forEach(sp => {
        sp.y -= sp.vy * 0.016;
        if (sp.y < 10) {
          sp.y = floorY - 5;
          sp.x = (sp.x + 137) % viewW;
        }
        ctx.fillStyle = sp.col;
        ctx.fillRect(Math.round(sp.x), Math.round(sp.y), sp.size, sp.size);
      });

      const poseIdx = Math.floor(t * 2.1) % posesL.length;
      const bobX = Math.sin(t * 2.4) * 18;
      drawPixelFighter(ctx, {
        x: Math.round(viewW * 0.24 + bobX),
        y: floorY,
        dir: 1,
        scale: 3.3,
        pose: posesL[poseIdx],
        attackPhase: 'active',
        prajiedCor: '#facc15',
        luvaCor: '#ef4444',
        shortEstilo: 'campeao_dourado',
        isBeltHolder: true,
        showMongkon: true,
        emRitmoTreino: true,
        animT: t
      });
      drawPixelFighter(ctx, {
        x: Math.round(viewW * 0.76 - bobX),
        y: floorY,
        dir: -1,
        scale: 3.3,
        pose: posesR[poseIdx],
        attackPhase: 'active',
        prajiedCor: '#38bdf8',
        luvaCor: '#0284c7',
        tomPele: 'negra',
        shortEstilo: 'tigre',
        showMongkon: true,
        emRitmoTreino: true,
        animT: t
      });

      titleRafId = requestAnimationFrame(renderFrame);
    };

    titleRafId = requestAnimationFrame(renderFrame);
  }

  function stopLobbyChibiIdleLoop() {
    if (lobbyIdleRafId) {
      cancelAnimationFrame(lobbyIdleRafId);
      lobbyIdleRafId = null;
    }
  }

  function renderChibiIdleStages(animT) {
    const isLobbyActive = document.getElementById('screen-lobby')?.classList.contains('active');
    const isVsActive = document.getElementById('screen-vs')?.classList.contains('active');

    if (isLobbyActive && lobbyData?.player) {
      const p = lobbyData.player;
      const prevCanvas = document.getElementById('playerPreviewCanvas');
      if (prevCanvas) {
        const pctx = prevCanvas.getContext('2d');
        pctx.imageSmoothingEnabled = false;
        pctx.clearRect(0, 0, 72, 72);
        drawPixelFighter(pctx, {
          x: 36,
          y: 63,
          dir: 1,
          facing: 1,
          scale: 1.45,
          state: 'IDLE',
          pose: 'idle',
          prajiedCor: p.prajied_cor,
          prajiedCorSec: p.prajied_cor_sec || p.prajied_cor,
          luvaCor: p.luva_cor,
          tomPele: p.tom_pele,
          cabelo: p.cabelo || null,
          genero: p.genero,
          showMongkon: Boolean(p.show_mongkon || p.prajied_nome === 'Instrutor'),
          emRitmoTreino: p.em_ritmo_treino,
          shortEstilo: p.short_equipado || 'padrao',
          isBeltHolder: Boolean(p.is_belt_holder),
          animT
        });
      }

      const listEl = document.getElementById('opponentsList');
      if (listEl) {
        listEl.querySelectorAll('canvas.chibi-mini-stage').forEach((canvas) => {
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.imageSmoothingEnabled = false;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          drawPixelFighter(ctx, {
            x: 24,
            y: 44,
            dir: -1,
            facing: -1,
            scale: 1.0,
            state: 'IDLE',
            pose: 'idle',
            prajiedCor: canvas.getAttribute('data-prajied') || '#e2e8f0',
            prajiedCorSec: canvas.getAttribute('data-prajied-sec') || canvas.getAttribute('data-prajied') || '#e2e8f0',
            luvaCor: canvas.getAttribute('data-luva') || '#ef4444',
            tomPele: canvas.getAttribute('data-pele') || 'branca',
            cabelo: canvas.getAttribute('data-cabelo') || null,
            genero: canvas.getAttribute('data-genero') || 'M',
            shortEstilo: canvas.getAttribute('data-short') || 'padrao',
            isBeltHolder: canvas.getAttribute('data-belt') === '1',
            showMongkon: canvas.getAttribute('data-mongkon') === '1',
            emRitmoTreino: canvas.getAttribute('data-ritmo') === '1',
            animT
          });
        });
      }
    }

    if (isVsActive && activeMatch) {
      const { player, opponent } = activeMatch;
      const vc1 = document.getElementById('vsPlayerCanvas');
      if (vc1 && player) {
        const c1 = vc1.getContext('2d');
        c1.imageSmoothingEnabled = false;
        c1.clearRect(0, 0, 96, 96);
        drawPixelFighter(c1, {
          x: 48,
          y: 86,
          dir: 1,
          facing: 1,
          scale: 1.9,
          state: 'IDLE',
          pose: 'idle',
          prajiedCor: player.prajied_cor,
          prajiedCorSec: player.prajied_cor_sec || player.prajied_cor,
          luvaCor: player.luva_cor,
          tomPele: player.tom_pele,
          cabelo: player.cabelo || null,
          genero: player.genero,
          showMongkon: true,
          emRitmoTreino: player.em_ritmo_treino,
          shortEstilo: player.short_equipado || 'padrao',
          isBeltHolder: Boolean(player.is_belt_holder),
          animT
        });
      }
      const vc2 = document.getElementById('vsOpponentCanvas');
      if (vc2 && opponent) {
        const c2 = vc2.getContext('2d');
        const isOpponentShadow = Boolean(opponent.is_boss_semanal || /sombra/i.test(String(opponent.nome_curto || opponent.nome_completo || '')));
        c2.imageSmoothingEnabled = false;
        c2.clearRect(0, 0, 96, 96);
        drawPixelFighter(c2, {
          x: 48,
          y: 86,
          dir: -1,
          facing: -1,
          scale: isOpponentShadow ? 2.0 : 1.9,
          state: 'IDLE',
          pose: 'idle',
          isShadowBoss: isOpponentShadow,
          prajiedCor: isOpponentShadow ? '#dc2626' : opponent.prajied_cor,
          prajiedCorSec: isOpponentShadow ? '#f5b800' : (opponent.prajied_cor_sec || opponent.prajied_cor),
          luvaCor: isOpponentShadow ? '#991b1b' : opponent.luva_cor,
          tomPele: opponent.tom_pele,
          cabelo: opponent.cabelo || null,
          genero: opponent.genero,
          showMongkon: true,
          emRitmoTreino: opponent.em_ritmo_treino,
          shortEstilo: isOpponentShadow ? 'preto_ouro' : (opponent.short_equipado || 'padrao'),
          isBeltHolder: Boolean(opponent.is_belt_holder),
          animT
        });
      }
    }
  }

  function startLobbyChibiIdleLoop() {
    stopLobbyChibiIdleLoop();
    lobbyIdleLastPaintMs = 0;
    const step = (now) => {
      const isLobbyActive = document.getElementById('screen-lobby')?.classList.contains('active');
      const isVsActive = document.getElementById('screen-vs')?.classList.contains('active');
      if (!isLobbyActive && !isVsActive) {
        lobbyIdleRafId = null;
        return;
      }
      if (!lobbyIdleLastPaintMs || (now - lobbyIdleLastPaintMs) >= 72) {
        lobbyIdleLastPaintMs = now;
        renderChibiIdleStages(now / 1000);
      }
      lobbyIdleRafId = requestAnimationFrame(step);
    };
    renderChibiIdleStages(performance.now() / 1000);
    lobbyIdleRafId = requestAnimationFrame(step);
  }

  function showScreen(name) {
    if (name !== 'fight' && engineCtrl) engineCtrl.resetControls();
    if (name !== 'title') stopTitleAttractLoop();
    if (name !== 'lobby' && name !== 'vs') stopLobbyChibiIdleLoop();
    document.body.classList.toggle('is-title', name === 'title');
    document.body.classList.toggle('is-fighting', name === 'fight');
    Object.entries(screens).forEach(([key, el]) => {
      if (el) el.classList.toggle('active', key === name);
    });
    if (name === 'title') startTitleAttractLoop();
    if (name === 'lobby' || name === 'vs') startLobbyChibiIdleLoop();
    if ((name === 'result' || name === 'vs' || name === 'lobby') && typeof window.scrollTo === 'function') {
      window.scrollTo(0, 0);
    }
  }

  const PILLAR_UI = [
    { key: 'forca', sigla: 'FOR', cor: '#f97316' },
    { key: 'agilidade', sigla: 'AGI', cor: '#22c55e' },
    { key: 'destreza', sigla: 'DES', cor: '#a855f7' },
    { key: 'vitalidade', sigla: 'VIT', cor: '#ef4444' },
    { key: 'inteligencia', sigla: 'INT', cor: '#38bdf8' }
  ];

  function renderPillarBars(pilares) {
    const maxVal = Math.max(20, ...PILLAR_UI.map(p => Number(pilares?.[p.key] ?? 1)));
    const barCap = Math.ceil(maxVal / 10) * 10;
    return PILLAR_UI.map(p => {
      const val = Number(pilares?.[p.key] ?? 1);
      const pct = Math.min(100, Math.round((val / barCap) * 100));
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
    const isPreview = Boolean(lobbyData.is_staff_preview);
    const quotaEl = document.getElementById('quotaBadge');
    if (quotaEl) {
      quotaEl.textContent = isPreview ? 'PREVIEW ADMIN' : `Lutas hoje: ${q.lutas_hoje}/${q.limite_diario}`;
    }
    const staffBannerEl = document.getElementById('staffPreviewBanner');
    if (staffBannerEl) {
      if (isPreview) {
        staffBannerEl.textContent = '👁️ MODO PRÉ-VISUALIZAÇÃO (ADMIN/PROFESSOR): lutas não contam no limite diário nem salvam no histórico. Para testar limites e revanches como atleta real, abra a Arena pelo Portal/Dossiê de um aluno.';
        staffBannerEl.style.display = 'block';
      } else {
        staffBannerEl.style.display = 'none';
      }
    }
    document.getElementById('playerNameLabel').textContent = p.nome_curto;
    document.getElementById('playerBeltLabel').textContent = p.prajied_nome;
    const rankTagEl = document.getElementById('playerRankTag');
    if (rankTagEl) {
      rankTagEl.textContent = `RANK ${p.rank}`;
      rankTagEl.title = p.rank_titulo || `Rank ${p.rank}`;
    }
    document.getElementById('playerArchetypeBox').innerHTML = `Arquétipo: <strong style="color:${sanitizeColor(p.arquetipo?.cor, '#38bdf8')}">${escapeHtml(p.arquetipo?.titulo || 'Equilibrado')}</strong>`;
    const extraCombos = Array.isArray(p.combos_especiais_graduacao) ? p.combos_especiais_graduacao : [];
    const combosHtml = extraCombos.length > 0
      ? `<div class="special-combos-list">${extraCombos.map(c => `<span class="special-combo-chip" style="border-color:${sanitizeColor(c.cor, '#f5b800')};" title="${escapeHtml(c.sequencia_label || c.descricao || '')}">🔥 ${escapeHtml(c.nome)} (${Array.isArray(c.hits) ? c.hits.length : 3}x)</span>`).join('')}</div>`
      : `<div style="font-size:10.5px;color:#94a3b8;margin:2px 0 6px 0;">Suba de graduação para liberar Combos Especiais extras na luta!</div>`;
    document.getElementById('playerSpecialBox').innerHTML = `Especial: <strong style="color:${sanitizeColor(p.especial_assinatura?.cor, '#ffe34d')}">${escapeHtml(p.especial_assinatura?.nome || 'Golpe do Tigre')}</strong>${combosHtml}`;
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
      const rk = be.ranking_rpg || {};
      const grad = be.graduacao || {};
      const pres = be.presenca || {};
      const mis = be.missoes || {};
      const rkBonus = Number(rk.atributos_bonus ?? p.atributo_bonus_rank ?? 0);
      const gradAttr = Number(grad.atributos_bonus ?? p.atributo_bonus_graduacao ?? 0);
      const gradCombos = Number(grad.combos_extras ?? extraCombos.length ?? 0);
      evoBox.innerHTML = `
        <strong style="color:#ffe34d;display:block;margin-bottom:4px;">🚀 Vantagens Reais Ativas</strong>
        <div>🏅 Rank RPG (${escapeHtml(rk.rank || p.rank || 'D')}): <strong>+${rkBonus} em cada atributo</strong></div>
        <div>🥋 Graduação: <strong>+${gradAttr} por atributo</strong> • <strong>+${gradCombos} combo(s) especial(is)</strong> • +${Number(grad.hp_bonus || 0)} HP / +${Number(grad.dano_bonus_pct || 0)}% dano / +${Number(grad.parry_bonus_ms || 0)}ms Parry</div>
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
      drawPixelFighter(pctx, {
        x: 36, y: 62, dir: 1, scale: 1.4,
        prajiedCor: p.prajied_cor, luvaCor: p.luva_cor, tomPele: p.tom_pele, genero: p.genero,
        showMongkon: true, emRitmoTreino: p.em_ritmo_treino,
        shortEstilo: p.short_equipado || 'padrao', isBeltHolder: Boolean(p.is_belt_holder)
      });
    }

    const revCount = (lobbyData.revanches || []).filter(r => r.pendente === true || (r.pendente === undefined && !r.visto)).length;
    document.getElementById('revanchesCountBadge').textContent = revCount > 0 ? `(${revCount})` : '';

    const beltBanner = document.getElementById('beltChampionBanner');
    if (beltBanner) {
      beltBanner.style.display = 'flex';
      const champ = lobbyData.cinturao;
      const beltAvatarEl = document.getElementById('beltChampionAvatar');
      const beltBtn = document.getElementById('btnChallengeBeltHolder');
      if (champ && champ.id) {
        if (beltAvatarEl) beltAvatarEl.innerHTML = renderAvatarHtml(champ.foto_url, champ.nome_curto, champ.prajied_cor || '#ffe34d', true);
        document.getElementById('beltChampionTitle').textContent = `👑 Rei do Ringue: ${champ.nome_curto} (${Number(champ.defesas || 0)} defesa(s))`;
        document.getElementById('beltChampionInfo').textContent = champ.id === p.id
          ? 'Você é o atual Campeão do Cinturão da Academia!'
          : `${champ.prajied_nome} • Derrote-o no PvP para tomar o Cinturão!`;
        if (beltBtn) {
          if (champ.id !== p.id && !lobbyData.is_staff_preview) {
            beltBtn.style.display = 'inline-block';
            beltBtn.setAttribute('data-challenge-id', String(champ.id));
          } else {
            beltBtn.style.display = 'none';
          }
        }
      } else {
        if (beltAvatarEl) beltAvatarEl.innerHTML = '';
        document.getElementById('beltChampionTitle').textContent = '👑 Cinturão da Academia — VAGO';
        document.getElementById('beltChampionInfo').textContent = 'Vença a primeira luta PvP para conquistar o Cinturão dourado!';
        if (beltBtn) beltBtn.style.display = 'none';
      }
    }

    const towerBestEl = document.getElementById('towerPersonalBest');
    if (towerBestEl) {
      const bestAndar = Number(p.torre_melhor_andar || 0);
      const bestTempo = Number(p.torre_melhor_tempo_seg || 0);
      towerBestEl.textContent = bestAndar > 0
        ? `Recorde: ${bestAndar}/5 (${bestTempo}s) • Chefe MD3!`
        : '5 andares progressivos • Chefe MD3!';
    }

    const regras = lobbyData.regras || {};
    const sparringBanner = document.getElementById('sparringBanner');
    if (sparringBanner) {
      sparringBanner.style.display = regras.permitir_sparring_ia === false ? 'none' : 'flex';
    }

    const periodoRanking = Number(regras.periodo_ranking_dias || 30);
    const tabRankingBtn = document.getElementById('tabRankingBtn');
    if (tabRankingBtn) {
      tabRankingBtn.textContent = '🏆 Ranking';
      tabRankingBtn.title = `Ranking da Temporada (${periodoRanking} dias)`;
    }
    const rankingRuleBanner = document.getElementById('rankingRuleBanner');
    if (rankingRuleBanner) {
      rankingRuleBanner.innerHTML = `⚖️ <strong>Ranking Justo (${periodoRanking} dias):</strong> Vencer lutadores <strong>sem avaliação</strong> (+4 pts) ou <strong>mais fracos</strong> (+6 a +14 pts) vale menos pontos. Desafie atletas avaliados e mais fortes (até <strong>+30 pts</strong>) para subir mais rápido!`;
    }

    const rulesStrip = document.getElementById('arenaRulesStrip');
    const rulesBtn = document.getElementById('btnToggleRulesTooltip');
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
      if (rulesBtn) {
        rulesBtn.classList.toggle('has-alert', isAlert);
        rulesBtn.title = `Regras da Arena: ${ruleMsgs.join(' • ')}`;
        const isExpanded = rulesBtn.getAttribute('aria-expanded') === 'true';
        rulesStrip.style.display = isExpanded ? 'block' : 'none';
      } else {
        rulesStrip.style.display = isAlert ? 'block' : 'none';
      }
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
    renderTowerRankingList();
    renderHallOfFameList();
    renderMasteryAndCosmetics();
    renderChibiIdleStages(performance.now() / 1000);
    if (document.getElementById('screen-lobby')?.classList.contains('active')) {
      startLobbyChibiIdleLoop();
    }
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
      const blocked = a.pode_desafiar_hoje === false;
      let blockLabel = '';
      if (blocked) {
        if (a.codigo_bloqueio === 'limite_por_oponente_dia') {
          blockLabel = `HOJE ${Number(a.lutas_hoje_contra || 0)}/${oppLimit}`;
        } else if (a.codigo_bloqueio === 'oponente_sem_avaliacao_bloqueado') {
          blockLabel = 'SEM RPG';
        } else if (a.codigo_bloqueio === 'checkin_obrigatorio') {
          blockLabel = 'CHECK-IN';
        } else if (a.codigo_bloqueio === 'exige_avaliacao_rpg') {
          blockLabel = 'SEM RPG';
        } else {
          blockLabel = 'LIMITE';
        }
      }
      const h2hTotal = Number(a.h2h?.total || 0);
      const streak = Number(a.streak_atual || 0);
      const bounty = Number(a.bounty_bonus || 0);
      const revBonus = Number(a.revanche_bonus || 0);
      const hasBonusHighlight = !blocked && (
        h2hTotal > 0 || bounty > 0 || Boolean(a.revanche_pendente) || Boolean(a.is_belt_holder) || pts >= 18
      );
      const btnLabel = blocked
        ? (a.codigo_bloqueio === 'limite_por_oponente_dia' ? '✅ JÁ LUTOU' : '🔒 BLOQ.')
        : (a.revanche_pendente ? '🔥 REVANCHE' : '⚔️ DESAFIAR');

      const rankBadge = a.avaliado_pelo_professor
        ? `<span class="opp-badge is-rank">RANK ${escapeHtml(a.rank)}</span>`
        : `<span class="opp-badge">NV. 1</span>`;
      const aiBadge = `<span class="opp-badge is-ai">${escapeHtml(formatShortAiLabel(a.estilo_ia))}</span>`;

      const borderCol = sanitizeColor(a.prajied_cor, '#f5b800');
      const secCol = sanitizeColor(a.prajied_cor_sec || a.prajied_cor, borderCol);
      const luvaCol = sanitizeColor(a.luva_cor, '#e62429');
      const tomPele = escapeHtml(a.tom_pele || 'branca');
      const cabeloAttr = escapeHtml(a.cabelo || '');
      const genero = a.genero === 'F' ? 'F' : 'M';
      const shortEst = escapeHtml(a.short_equipado || 'padrao');
      const mongkonFlag = (a.show_mongkon || a.is_belt_holder) ? '1' : '0';

      return `
      <div class="opponent-row">
        <div class="opponent-left">
          <canvas
            class="fighter-avatar chibi-mini-stage"
            width="48"
            height="48"
            style="border-color:${borderCol};"
            data-prajied="${borderCol}"
            data-prajied-sec="${secCol}"
            data-luva="${luvaCol}"
            data-pele="${tomPele}"
            data-cabelo="${cabeloAttr}"
            data-genero="${genero}"
            data-short="${shortEst}"
            data-belt="${a.is_belt_holder ? '1' : '0'}"
            data-mongkon="${mongkonFlag}"
            data-ritmo="${a.em_ritmo_treino ? '1' : '0'}"
            title="${escapeHtml(a.prajied_nome)}">
          </canvas>
          <div class="opponent-meta">
            <strong>${a.is_belt_holder ? '👑 ' : ''}${escapeHtml(a.nome_curto)}${a.em_ritmo_treino ? ' 🔥' : ''}${a.is_maior_rival ? ' ⚔️RIVAL' : ''}</strong>
            <div class="opp-badges-row">
              ${rankBadge}
              ${aiBadge}
              ${pts > 0 ? `<span class="reward-pill ${rewardCls}">+${pts}${bounty > 0 ? `+${bounty}` : ''} PTS</span>` : ''}
              ${a.revanche_pendente ? `<span class="revanche-status-pill is-pending-loss">🔥 REVANCHE${revBonus > 0 ? ` +${revBonus}` : ''}</span>` : ''}
              ${h2hTotal > 0 ? `<span class="h2h-pill">PLACAR ${Number(a.h2h.vitorias)}x${Number(a.h2h.derrotas)}</span>` : ''}
              ${streak >= 3 ? `<span class="streak-pill">🔥 ${streak}X</span>` : ''}
              ${a.dna_label ? `<span class="dna-pill">🧬 ${escapeHtml(a.dna_label)}</span>` : ''}
              ${blocked && blockLabel ? `<span class="blocked-pill">${escapeHtml(blockLabel)}</span>` : ''}
            </div>
            <div class="opp-attrs-line">
              FOR ${Number(a.pilares.forca).toFixed(0)}<span class="attr-sep">|</span>AGI ${Number(a.pilares.agilidade).toFixed(0)}<span class="attr-sep">|</span>DES ${Number(a.pilares.destreza).toFixed(0)}<span class="attr-sep">|</span>VIT ${Number(a.pilares.vitalidade).toFixed(0)}<span class="attr-sep">|</span>INT ${Number(a.pilares.inteligencia).toFixed(0)}
            </div>
          </div>
        </div>
        <button type="button" class="btn-8bit ${blocked ? '' : 'primary'}${hasBonusHighlight ? ' has-bonus-glow' : ''}" data-challenge-id="${Number(a.id)}" ${blocked ? 'disabled' : ''} title="${escapeHtml(a.motivo_bloqueio || 'Desafiar colega')}">${btnLabel}</button>
      </div>
    `;
    }).join('');
    renderChibiIdleStages(performance.now() / 1000);
  }

  function renderRevancheRow(r) {
    const blocked = r.pode_desafiar_hoje === false;
    const status = r.status_revanche || (r.visto ? 'vista' : (r.voce_venceu_fantasma ? 'pendente_defesa' : 'pendente_derrota'));
    const isPending = r.pendente === true || (r.pendente === undefined && !r.visto);
    const blockedLabel = r.codigo_bloqueio === 'limite_por_oponente_dia'
      ? '✅ Já lutou hoje'
      : (r.codigo_bloqueio === 'checkin_obrigatorio' ? '🔒 Check-in' : '🔒 Bloqueado');

    let cardClass = isPending ? 'revanche-card-pending' : 'revanche-card-done';
    let badgeHtml = '';
    let subText = '';
    let mainBtnLabel = '⚔️ Desafiar de Novo';
    let showDismiss = false;

    if (status === 'pendente_derrota') {
      const bonusPts = Number(r.bonus_revanche || 4);
      badgeHtml = `<span class="revanche-status-pill is-pending-loss">🔥 Revanche (+${bonusPts} pts se vencer)</span>`;
      subText = `${escapeHtml(r.prajied_nome)} • Desafiou seu Fantasma • Você perdeu por ${escapeHtml(r.placar)}`;
      mainBtnLabel = '🔥 Fazer Revanche';
    } else if (status === 'pendente_defesa') {
      badgeHtml = `<span class="revanche-status-pill is-pending-win">🛡️ Defesa Vitoriosa</span>`;
      subText = `${escapeHtml(r.prajied_nome)} • Desafiou seu Fantasma • Seu Fantasma venceu por ${escapeHtml(r.placar)}`;
      mainBtnLabel = '⚔️ Devolver Desafio';
      showDismiss = true;
    } else if (status === 'vingada') {
      badgeHtml = `<span class="revanche-status-pill is-avenged">✅ REVANCHE VENCIDA (${escapeHtml(r.resposta_placar || '')})</span>`;
      subText = `Você deu o troco! (Antes: fantasma ${r.voce_venceu_fantasma ? 'venceu' : 'perdeu'} por ${escapeHtml(r.placar)})`;
    } else if (status === 'respondida_derrota') {
      badgeHtml = `<span class="revanche-status-pill is-lost">⚔️ Revanche disputada (${escapeHtml(r.resposta_placar || '')})</span>`;
      subText = `Você tentou o troco e perdeu (Antes: fantasma ${r.voce_venceu_fantasma ? 'venceu' : 'perdeu'} por ${escapeHtml(r.placar)})`;
    } else {
      badgeHtml = `<span class="revanche-status-pill is-seen">🛡️ Defesa confirmada (${escapeHtml(r.placar)})</span>`;
      subText = `${escapeHtml(r.prajied_nome)} • ${r.voce_venceu_fantasma ? 'Seu Fantasma venceu' : 'Seu Fantasma perdeu'} por ${escapeHtml(r.placar)}`;
    }

    const actionLabel = blocked ? blockedLabel : mainBtnLabel;
    return `
      <div class="opponent-row ${cardClass}">
        <div class="opponent-left">
          ${renderAvatarHtml(r.desafiante_foto_url, r.desafiante_nome, r.prajied_cor, false)}
          <div class="opponent-meta">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong>${escapeHtml(r.desafiante_nome)}</strong>
              ${badgeHtml}
            </div>
            <div class="opponent-sub">${subText}</div>
          </div>
        </div>
        <div class="revanche-actions">
          ${showDismiss ? `<button type="button" class="btn-8bit" data-dismiss-revanche-id="${Number(r.id)}" title="Marcar este aviso como ciente">✓ Ciente</button>` : ''}
          <button type="button" class="btn-8bit ${blocked ? '' : 'primary'}" data-challenge-id="${Number(r.desafiante_id)}" ${blocked ? 'disabled' : ''} title="${escapeHtml(r.motivo_bloqueio || actionLabel)}">${actionLabel}</button>
        </div>
      </div>
    `;
  }

  function renderRevanchesList() {
    const listEl = document.getElementById('revanchesList');
    if (!listEl || !lobbyData) return;
    const rows = lobbyData.revanches || [];
    if (rows.length === 0) {
      listEl.innerHTML = `<div style="padding:18px;text-align:center;color:#94a3b8;font-size:13px;">Nenhum colega desafiou seu Lutador Fantasma ainda.</div>`;
      return;
    }

    const pendingRows = rows.filter(r => r.pendente === true || (r.pendente === undefined && !r.visto));
    const doneRows = rows.filter(r => !pendingRows.includes(r));

    const parts = [];
    if (pendingRows.length > 0) {
      parts.push(`<div class="revanche-section-title">🔥 Aguardando sua Resposta (${pendingRows.length})</div>`);
      parts.push(pendingRows.map(renderRevancheRow).join(''));
    }
    if (doneRows.length > 0) {
      parts.push(`<div class="revanche-section-title">📜 Histórico de Revanches &amp; Defesas (${doneRows.length})</div>`);
      parts.push(doneRows.map(renderRevancheRow).join(''));
    }
    listEl.innerHTML = parts.join('');
  }

  async function dismissRevancheNotice(partidaId) {
    try {
      await apiRequest('/api/aluno/arena/revanches/marcar-vistas', {
        method: 'POST',
        body: JSON.stringify({ partida_id: Number(partidaId) })
      });
      await loadLobby();
    } catch (err) {
      alert(err.message || 'Não foi possível marcar o aviso como ciente.');
    }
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

  function renderTowerRankingList() {
    const listEl = document.getElementById('towerRankingList');
    if (!listEl || !lobbyData) return;
    const rows = lobbyData.ranking_torre || [];
    if (rows.length === 0) {
      listEl.innerHTML = `<div style="padding:12px;text-align:center;color:#94a3b8;font-size:12.5px;">Nenhum atleta escalou a Torre do Tatame ainda. Seja o primeiro!</div>`;
      return;
    }
    listEl.innerHTML = rows.map(t => `
      <div class="opponent-row">
        <div class="opponent-left">
          <span class="pixel-font" style="font-size:22px;color:${t.posicao === 1 ? '#ffe34d' : '#94a3b8'};min-width:26px;">#${Number(t.posicao)}</span>
          ${renderAvatarHtml(t.foto_url, t.nome_curto, t.prajied_cor, true)}
          <div class="opponent-meta">
            <strong>${escapeHtml(t.nome_curto)}</strong>
            <div class="opponent-sub">${escapeHtml(t.prajied_nome)} • Melhor marca em ${Number(t.torre_melhor_tempo_seg || 0)}s</div>
          </div>
        </div>
        <div class="ranking-score-col">
          <strong>Andar ${Number(t.torre_melhor_andar || 0)}/5</strong>
          <small style="color:#c4b5fd;">${Number(t.torre_melhor_andar) >= 5 ? '🏆 Zerou' : 'Em progresso'}</small>
        </div>
      </div>
    `).join('');
  }

  function renderHallOfFameList() {
    const listEl = document.getElementById('hallOfFameList');
    if (!listEl || !lobbyData) return;
    const rows = lobbyData.hall_da_fama || [];
    if (rows.length === 0) {
      listEl.innerHTML = `<div style="padding:12px;text-align:center;color:#94a3b8;font-size:12.5px;">O Hall da Fama será preenchido ao encerramento da temporada atual.</div>`;
      return;
    }
    listEl.innerHTML = rows.map(h => `
      <div class="hall-fama-card">
        <strong style="color:#ffe34d;font-size:13.5px;">🏛️ ${escapeHtml(h.temporada_nome)}</strong>
        <div class="opponent-sub" style="margin-top:4px;color:#e2e8f0;">
          🥇 ${escapeHtml(h.campeao_nome)} (${Number(h.campeao_pontos || 0)} pts)
          ${h.vice_nome ? ` • 🥈 ${escapeHtml(h.vice_nome)} (${Number(h.vice_pontos || 0)})` : ''}
          ${h.terceiro_nome ? ` • 🥉 ${escapeHtml(h.terceiro_nome)} (${Number(h.terceiro_pontos || 0)})` : ''}
        </div>
      </div>
    `).join('');
  }

  function renderMasteryAndCosmetics() {
    if (!lobbyData || !lobbyData.player) return;
    const p = lobbyData.player;
    const titles = Array.isArray(p.maestria_titulos) ? p.maestria_titulos : [];
    const cos = p.cosmeticos || { shorts: [], ringues: [] };

    const titlesGrid = document.getElementById('masteryTitlesGrid');
    if (titlesGrid) {
      titlesGrid.innerHTML = titles.map(t => {
        const equipped = p.titulo_arena_equipado === t.id;
        return `
          <div class="mastery-card ${t.desbloqueado ? 'unlocked' : ''} ${equipped ? 'equipped' : ''}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <strong style="color:${t.desbloqueado ? '#ffe34d' : '#cbd5e1'};font-size:13px;">${t.desbloqueado ? '🏅' : '🔒'} ${escapeHtml(t.nome)}</strong>
              <small style="color:#94a3b8;font-weight:800;">${Number(t.atual)}/${Number(t.meta)}</small>
            </div>
            <span style="font-size:11.5px;color:#94a3b8;">${escapeHtml(t.descricao)}</span>
            ${t.desbloqueado
              ? `<button type="button" class="btn-8bit ${equipped ? 'cyan' : ''}" data-equip-title="${escapeHtml(t.id)}" style="margin-top:4px;">${equipped ? '✅ Equipado' : 'Equipar Título'}</button>`
              : ''}
          </div>
        `;
      }).join('');
    }

    const shortsGrid = document.getElementById('cosmeticShortsGrid');
    if (shortsGrid) {
      shortsGrid.innerHTML = (cos.shorts || []).map(s => {
        const equipped = (p.short_equipado || 'padrao') === s.id;
        return `
          <div class="cosmetic-card ${equipped ? 'equipped' : ''} ${s.desbloqueado ? '' : 'locked'}">
            <strong style="color:#f8fafc;">${s.desbloqueado ? '🩳' : '🔒'} ${escapeHtml(s.nome)}</strong>
            <span style="font-size:11px;color:#94a3b8;">${escapeHtml(s.desbloqueado ? s.descricao : s.requisito)}</span>
            ${s.desbloqueado
              ? `<button type="button" class="btn-8bit ${equipped ? 'cyan' : ''}" data-equip-short="${escapeHtml(s.id)}">${equipped ? '✅ Em uso' : 'Vestir Short'}</button>`
              : ''}
          </div>
        `;
      }).join('');
    }

    const stagesGrid = document.getElementById('cosmeticStagesGrid');
    if (stagesGrid) {
      stagesGrid.innerHTML = (cos.ringues || []).map(r => {
        const equipped = (p.ringue_equipado || 'tatame') === r.id;
        return `
          <div class="cosmetic-card ${equipped ? 'equipped' : ''} ${r.desbloqueado ? '' : 'locked'}">
            <strong style="color:#f8fafc;">${r.desbloqueado ? '🏟️' : '🔒'} ${escapeHtml(r.nome)}</strong>
            <span style="font-size:11px;color:#94a3b8;">${escapeHtml(r.desbloqueado ? r.descricao : r.requisito)}</span>
            ${r.desbloqueado
              ? `<button type="button" class="btn-8bit ${equipped ? 'cyan' : ''}" data-equip-stage="${escapeHtml(r.id)}">${equipped ? '✅ Ativo' : 'Selecionar Ringue'}</button>`
              : ''}
          </div>
        `;
      }).join('');
    }

    const quoteInput = document.getElementById('inputVictoryQuote');
    if (quoteInput) quoteInput.value = p.frase_vitoria || '';
  }

  async function savePersonalization(overrides = {}) {
    if (!lobbyData || !lobbyData.player || lobbyData.is_staff_preview) return;
    const p = lobbyData.player;
    const quoteInput = document.getElementById('inputVictoryQuote');
    const payload = {
      short_equipado: overrides.short_equipado ?? p.short_equipado ?? 'padrao',
      ringue_equipado: overrides.ringue_equipado ?? p.ringue_equipado ?? 'tatame',
      titulo_arena_equipado: overrides.titulo_arena_equipado !== undefined
        ? overrides.titulo_arena_equipado
        : (p.titulo_arena_equipado || null),
      frase_vitoria: overrides.frase_vitoria !== undefined
        ? overrides.frase_vitoria
        : (quoteInput ? quoteInput.value : p.frase_vitoria)
    };
    try {
      const res = await apiRequest('/api/aluno/arena/personalizar', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      if (res.data) {
        lobbyData.player.short_equipado = res.data.short_equipado;
        lobbyData.player.ringue_equipado = res.data.ringue_equipado;
        lobbyData.player.titulo_arena_equipado = res.data.titulo_arena_equipado;
        lobbyData.player.frase_vitoria = res.data.frase_vitoria;
        renderLobby();
      }
    } catch (err) {
      alert(err.message || 'Não foi possível salvar personalização.');
    }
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
    const { player, opponent, ai_profile, revanche } = match;
    const vsRevEl = document.getElementById('vsRevancheBanner');
    if (vsRevEl) {
      if (revanche) {
        vsRevEl.style.display = 'block';
        if (revanche.fantasma_perdeu) {
          vsRevEl.textContent = `🔥 LUTA DE REVANCHE! Seu fantasma perdeu por ${revanche.placar_anterior} — vença agora para concluir a revanche e ganhar +${Number(revanche.bonus_elegivel || 4)} pts bônus!`;
        } else {
          vsRevEl.textContent = `🛡️ DEVOLUÇÃO DE DESAFIO! Seu fantasma já venceu por ${revanche.placar_anterior} — confirme sua vitória no ringue!`;
        }
      } else {
        vsRevEl.style.display = 'none';
      }
    }
    document.getElementById('vsPlayerName').textContent = `${player.is_belt_holder ? '👑 ' : ''}${player.nome_curto}${player.em_ritmo_treino ? ' 🔥' : ''}`;
    const pTitleEl = document.getElementById('vsPlayerTitle');
    if (pTitleEl) pTitleEl.textContent = player.titulo_arena_label ? `🏅 ${player.titulo_arena_label}` : '';
    const pExtras = Array.isArray(player.combos_especiais_graduacao) ? player.combos_especiais_graduacao.length : 0;
    const oExtras = Array.isArray(opponent.combos_especiais_graduacao) ? opponent.combos_especiais_graduacao.length : 0;
    document.getElementById('vsPlayerMeta').textContent = `${player.prajied_nome} • Rank ${player.rank} • ${player.especial_assinatura?.nome || 'Especial'}${pExtras > 0 ? ` (+${pExtras} combo${pExtras > 1 ? 's' : ''})` : ''}`;

    document.getElementById('vsOpponentName').textContent = `${opponent.is_belt_holder ? '👑 ' : ''}${opponent.nome_curto}${opponent.is_boss_semanal ? ' 👑' : (opponent.em_ritmo_treino ? ' 🔥' : '')}`;
    const oTitleEl = document.getElementById('vsOpponentTitle');
    if (oTitleEl) oTitleEl.textContent = opponent.titulo_arena_label ? `🏅 ${opponent.titulo_arena_label}` : '';
    document.getElementById('vsOpponentMeta').textContent = `${opponent.prajied_nome} • IA: ${ai_profile.estilo_label}${ai_profile.dna_label ? ` (${ai_profile.dna_label})` : ''}${oExtras > 0 ? ` • +${oExtras} combo${oExtras > 1 ? 's' : ''}` : ''}`;

    const vc1 = document.getElementById('vsPlayerCanvas');
    if (vc1) {
      const c1 = vc1.getContext('2d');
      c1.imageSmoothingEnabled = false;
      c1.clearRect(0, 0, 96, 96);
      drawPixelFighter(c1, {
        x: 48, y: 86, dir: 1, facing: 1, scale: 1.9, state: 'IDLE', pose: 'idle',
        prajiedCor: player.prajied_cor, prajiedCorSec: player.prajied_cor_sec || player.prajied_cor,
        luvaCor: player.luva_cor, tomPele: player.tom_pele, cabelo: player.cabelo || null,
        genero: player.genero, showMongkon: true, emRitmoTreino: player.em_ritmo_treino,
        shortEstilo: player.short_equipado || 'padrao', isBeltHolder: Boolean(player.is_belt_holder)
      });
    }

    const vc2 = document.getElementById('vsOpponentCanvas');
    if (vc2) {
      const c2 = vc2.getContext('2d');
      const isOpponentShadow = Boolean(opponent.is_boss_semanal || /sombra/i.test(String(opponent.nome_curto || opponent.nome_completo || '')));
      c2.imageSmoothingEnabled = false;
      c2.clearRect(0, 0, 96, 96);
      drawPixelFighter(c2, {
        x: 48, y: 86, dir: -1, facing: -1, scale: isOpponentShadow ? 2.0 : 1.9, state: 'IDLE', pose: 'idle',
        isShadowBoss: isOpponentShadow,
        prajiedCor: isOpponentShadow ? '#dc2626' : opponent.prajied_cor,
        prajiedCorSec: isOpponentShadow ? '#f5b800' : (opponent.prajied_cor_sec || opponent.prajied_cor),
        luvaCor: isOpponentShadow ? '#991b1b' : opponent.luva_cor, tomPele: opponent.tom_pele, cabelo: opponent.cabelo || null,
        genero: opponent.genero, showMongkon: true, emRitmoTreino: opponent.em_ritmo_treino,
        shortEstilo: isOpponentShadow ? 'preto_ouro' : (opponent.short_equipado || 'padrao'), isBeltHolder: Boolean(opponent.is_belt_holder)
      });
    }

    const vsMaxRaw = Math.max(
      20,
      ...PILLAR_UI.flatMap(p => [Number(player.pilares[p.key] || 0), Number(opponent.pilares[p.key] || 0)])
    );
    const vsCap = Math.ceil(vsMaxRaw / 10) * 10;
    document.getElementById('vsCompareList').innerHTML = PILLAR_UI.map(p => {
      const pv = Number(player.pilares[p.key] || 0);
      const ov = Number(opponent.pilares[p.key] || 0);
      return `
        <div class="vs-compare-row">
          <span style="text-align:right;color:${pv >= ov ? '#4ade80' : '#cbd5e1'}">${pv.toFixed(1)}</span>
          <div class="stat-track"><div class="stat-fill" style="width:${Math.min(100, (pv/vsCap)*100)}%;background:${p.cor};float:right;"></div></div>
          <span style="text-align:center;color:${p.cor}">${p.sigla}</span>
          <div class="stat-track"><div class="stat-fill" style="width:${Math.min(100, (ov/vsCap)*100)}%;background:${p.cor};"></div></div>
          <span style="color:${ov >= pv ? '#fca5a5' : '#cbd5e1'}">${ov.toFixed(1)}</span>
        </div>
      `;
    }).join('');
  }

  function startBagTraining() {
    if (!lobbyData || !lobbyData.player || !engineCtrl) return;
    activeMatch = {
      is_training: true,
      ringue_equipado: 'academia',
      match_token: null,
      player: lobbyData.player,
      opponent: {
        id: null,
        nome_completo: 'Saco de Pancadas PRO',
        nome_curto: 'Saco de Pancadas',
        prajied_nome: 'Academia PRO COMBATE',
        pilares: { forca: 1, agilidade: 1, destreza: 1, vitalidade: 1, inteligencia: 1 },
        combat_stats: {
          maxHp: 9999,
          maxStamina: 999,
          staminaRegen: 50,
          damageMult: 1,
          guardBreakMult: 1,
          moveSpeedMult: 1,
          cooldownScale: 1,
          critChance: 0,
          parryWindowMs: 0,
          counterBonus: 0,
          specialChargeMult: 1,
          telegraphBonusMs: 0
        }
      },
      ai_profile: { is_heavy_bag: true }
    };
    engineCtrl.startCombat(activeMatch);
  }

  async function startTowerRun() {
    try {
      const res = await apiRequest('/api/aluno/arena/torre/iniciar', { method: 'POST', body: '{}' });
      const data = res.data;
      towerState = {
        torre_token: data.torre_token,
        player: data.player,
        andares: data.andares || [],
        floorIndex: 0,
        hpRatio: 1,
        startAtMs: Date.now(),
        agg: { parries: 0, checks: 0, combos: 0, counters: 0, dodges: 0, perfect_rounds: 0, criticos: 0, especiais_usados: 0, dano_causado: 0 }
      };
      launchCurrentTowerFloor();
    } catch (err) {
      alert(err.message || 'Não foi possível iniciar a Torre do Tatame.');
    }
  }

  function launchCurrentTowerFloor() {
    if (!towerState || !towerState.andares[towerState.floorIndex]) return;
    const floor = towerState.andares[towerState.floorIndex];
    activeMatch = {
      is_tower: true,
      tower_floor: floor.andar,
      tower_tier_label: floor.tier_label || floor.opponent?.tower_tier_label || '',
      roundsToWin: Number(floor.rounds_to_win || (floor.andar >= 5 ? 2 : 1)),
      startHpRatio: towerState.hpRatio,
      match_token: towerState.torre_token,
      player: towerState.player,
      opponent: floor.opponent,
      ai_profile: floor.ai_profile
    };
    engineCtrl.startCombat(activeMatch);
  }

  async function finalizeTowerRun(floorsCleared) {
    const t = towerState;
    towerState = null;
    const dur = Math.max(4, Math.min(900, Math.round((Date.now() - t.startAtMs) / 1000)));
    document.getElementById('resultTitle').textContent = floorsCleared >= 5 ? 'TORRE CONQUISTADA!' : `TORRE: ANDAR ${floorsCleared}/5`;
    document.getElementById('resultTitle').className = `result-banner ${floorsCleared >= 5 ? 'win' : 'lose'}`;
    document.getElementById('resultScoreText').textContent = `${floorsCleared} andar(es) vencido(s) em ${dur}s`;
    document.getElementById('resParries').textContent = String(t.agg.parries);
    document.getElementById('resChecks').textContent = String(t.agg.checks);
    document.getElementById('resCombos').textContent = String(t.agg.combos);
    document.getElementById('resCounters').textContent = String(t.agg.counters);
    document.getElementById('resDodges').textContent = String(t.agg.dodges);
    document.getElementById('resCrits').textContent = String(t.agg.criticos);
    document.getElementById('resSpecials').textContent = String(t.agg.especiais_usados);
    document.getElementById('resDamage').textContent = String(t.agg.dano_causado);
    const rankBannerEl = document.getElementById('resultRankingBanner');
    const revBannerEl = document.getElementById('resultRevancheBanner');
    const beltBannerEl = document.getElementById('resultBeltBanner');
    const titlesBannerEl = document.getElementById('resultTitlesBanner');
    if (rankBannerEl) {
      rankBannerEl.className = 'result-ranking-banner';
      rankBannerEl.style.display = 'none';
    }
    if (revBannerEl) revBannerEl.style.display = 'none';
    if (beltBannerEl) beltBannerEl.style.display = 'none';
    if (titlesBannerEl) titlesBannerEl.style.display = 'none';
    const btnRematchReset = document.getElementById('btnResultRematch');
    if (btnRematchReset) {
      btnRematchReset.disabled = false;
      btnRematchReset.textContent = 'Lutar Novamente';
    }
    const retryBtnReset = document.getElementById('btnRetrySaveMatch');
    if (retryBtnReset) retryBtnReset.style.display = 'none';
    document.getElementById('resultBossBanner').style.display = 'none';
    document.getElementById('resultTrainingTip').textContent = 'Salvando escalada na Torre do Tatame...';
    showScreen('result');

    try {
      const res = await apiRequest('/api/aluno/arena/torre/finalizar', {
        method: 'POST',
        retryOnNetworkError: true,
        body: JSON.stringify({
          torre_token: t.torre_token,
          andar_alcancado: floorsCleared,
          duracao_segundos: dur,
          ...t.agg
        })
      });
      if (rankBannerEl) {
        rankBannerEl.textContent = res.data?.novo_recorde
          ? `🏯 NOVO RECORDE NA TORRE! Andar ${floorsCleared}/5 (${dur}s)`
          : `🏯 Torre encerrada no andar ${floorsCleared}/5 (${dur}s)`;
        rankBannerEl.style.display = 'block';
      }
      if (titlesBannerEl && Array.isArray(res.data?.novos_titulos) && res.data.novos_titulos.length > 0) {
        titlesBannerEl.textContent = `🏅 Novo(s) Título(s) desbloqueado(s): ${res.data.novos_titulos.map(x => x.nome).join(', ')}`;
        titlesBannerEl.style.display = 'block';
      }
      document.getElementById('resultTrainingTip').textContent = floorsCleared >= 5
        ? 'Incrível! Você venceu todos os 5 andares da Torre do Tatame!'
        : 'Use check de canela, parry e combos rápidos para chegar ao 5º andar sem perder vida!';
      loadLobby().catch(() => {});
    } catch (err) {
      document.getElementById('resultTrainingTip').textContent = err.message || 'Torre encerrada.';
    }
  }

  async function submitMatchFinalization(payload) {
    const rankBannerEl = document.getElementById('resultRankingBanner');
    const revBannerEl = document.getElementById('resultRevancheBanner');
    const beltBannerEl = document.getElementById('resultBeltBanner');
    const titlesBannerEl = document.getElementById('resultTitlesBanner');
    const retryBtn = document.getElementById('btnRetrySaveMatch');

    if (rankBannerEl) {
      rankBannerEl.className = 'result-ranking-banner';
      rankBannerEl.style.display = 'none';
    }
    document.getElementById('resultTrainingTip').textContent = 'Salvando luta e analisando atributos...';

    try {
      const res = await apiRequest('/api/aluno/arena/finalizar', {
        method: 'POST',
        retryOnNetworkError: true,
        body: JSON.stringify(payload)
      });
      pendingSavePayload = null;
      if (retryBtn) {
        retryBtn.style.display = 'none';
        retryBtn.disabled = false;
        retryBtn.textContent = '🔄 Tentar Salvar Novamente';
      }

      let tipMsg = res.data?.dica_treino || 'Continue treinando no tatame para elevar seus atributos RPG!';
      if (res.data?.partida_id == null && lobbyData?.is_staff_preview) {
        tipMsg += ' (Modo pré-visualização de professor: lutas não alteram o histórico de alunos.)';
      }
      document.getElementById('resultTrainingTip').textContent = tipMsg;
      if (rankBannerEl && res.data?.motivo_pontuacao) {
        const ptsGanhos = Number(res.data?.pontos_ranking_ganhos || 0);
        const bounty = Number(res.data?.bounty_bonus || 0);
        const revBonusRes = Number(res.data?.revanche_bonus || 0);
        const extraTags = [];
        if (bounty > 0) extraTags.push(`+${bounty} bônus sequência`);
        if (revBonusRes > 0) extraTags.push(`+${revBonusRes} bônus revanche`);
        rankBannerEl.textContent = ptsGanhos > 0
          ? `🏆 +${ptsGanhos} pts no Ranking${extraTags.length > 0 ? ` (${extraTags.join(' • ')})` : ''} — ${res.data.motivo_pontuacao}`
          : `⚖️ ${res.data.motivo_pontuacao}`;
        rankBannerEl.style.display = 'block';
      }
      if (revBannerEl && res.data?.revanche_resultado) {
        const rr = res.data.revanche_resultado;
        if (rr.venceu && rr.fantasma_perdeu_antes) {
          revBannerEl.textContent = `🔥 REVANCHE CONCLUÍDA! Você deu o troco em ${rr.oponente_nome} por ${rr.placar_revanche}${Number(rr.bonus_pontos || 0) > 0 ? ` (+${Number(rr.bonus_pontos)} pts bônus de Revanche)` : ''}!`;
        } else if (rr.venceu && !rr.fantasma_perdeu_antes) {
          revBannerEl.textContent = `🛡️ SUPERIORIDADE CONFIRMADA! Você venceu ${rr.oponente_nome} novamente (${rr.placar_revanche})!`;
        } else {
          revBannerEl.textContent = `⚔️ Revanche registrada contra ${rr.oponente_nome} (${rr.placar_revanche}). Evolua no tatame e desafie novamente amanhã!`;
        }
        revBannerEl.style.display = 'block';
      }
      const btnRematch = document.getElementById('btnResultRematch');
      if (btnRematch && res.data?.pode_lutar_novamente_contra_oponente === false && lastOpponentUsed?.oponente_tipo === 'aluno') {
        btnRematch.disabled = true;
        btnRematch.textContent = '✅ Limite atingido contra este atleta';
      }
      if (beltBannerEl && res.data?.cinturao_evento) {
        const beltMsgs = {
          conquistou_vago: '👑 VOCÊ CONQUISTOU O CINTURÃO DA ACADEMIA!',
          tomou_cinturao: '👑 NOVO REI DO RINGUE! Você tomou o Cinturão da Academia!',
          defendeu_cinturao: '👑 Você defendeu com sucesso o Cinturão da Academia!',
          perdeu_cinturao: '⚠️ Você perdeu o Cinturão da Academia! Peça revanche!'
        };
        if (beltMsgs[res.data.cinturao_evento]) {
          beltBannerEl.textContent = beltMsgs[res.data.cinturao_evento];
          beltBannerEl.style.display = 'block';
        }
      }
      if (titlesBannerEl && Array.isArray(res.data?.novos_titulos) && res.data.novos_titulos.length > 0) {
        titlesBannerEl.textContent = `🏅 Novo(s) Título(s) de Maestria desbloqueado(s): ${res.data.novos_titulos.map(x => x.nome).join(', ')}`;
        titlesBannerEl.style.display = 'block';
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
      if (!lobbyData?.is_staff_preview && res.data?.lutas_hoje !== undefined) {
        const quotaEl = document.getElementById('quotaBadge');
        if (quotaEl) {
          quotaEl.textContent = `Lutas hoje: ${Number(res.data.lutas_hoje)}/${Number(res.data.limite_diario || 10)}`;
        }
      }
      loadLobby().catch(() => {});
    } catch (err) {
      pendingSavePayload = payload;
      if (retryBtn) {
        retryBtn.style.display = 'inline-block';
        retryBtn.disabled = false;
        retryBtn.textContent = '🔄 Tentar Salvar Novamente';
      }
      if (rankBannerEl) {
        rankBannerEl.className = 'result-ranking-banner is-error';
        rankBannerEl.textContent = `⚠️ Não foi possível salvar o resultado desta luta: ${err.message || 'Erro de comunicação'}`;
        rankBannerEl.style.display = 'block';
      }
      document.getElementById('resultTrainingTip').textContent = err.message || 'Luta encerrada.';
    }
  }

  async function handleMatchComplete({ match_token, rounds_vencidos, rounds_perdidos, duracao_segundos, venceu, remaining_hp_ratio, telemetry }) {
    if (activeMatch && activeMatch.is_tower && towerState) {
      ['parries', 'checks', 'combos', 'counters', 'dodges', 'perfect_rounds', 'criticos', 'especiais_usados', 'dano_causado'].forEach(k => {
        towerState.agg[k] += Number(telemetry[k] || 0);
      });
      if (venceu) {
        const cleared = towerState.floorIndex + 1;
        if (cleared >= towerState.andares.length) {
          await finalizeTowerRun(5);
          return;
        }
        towerState.floorIndex++;
        const healBonus = towerState.floorIndex >= 4 ? 0.15 : 0.20;
        towerState.hpRatio = Math.min(1, Math.max(0.2, Number(remaining_hp_ratio || 0.5) + healBonus));
        launchCurrentTowerFloor();
        return;
      }
      await finalizeTowerRun(towerState.floorIndex);
      return;
    }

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
    const revBannerEl = document.getElementById('resultRevancheBanner');
    const beltBannerEl = document.getElementById('resultBeltBanner');
    const titlesBannerEl = document.getElementById('resultTitlesBanner');
    if (revBannerEl) revBannerEl.style.display = 'none';
    if (beltBannerEl) beltBannerEl.style.display = 'none';
    if (titlesBannerEl) titlesBannerEl.style.display = 'none';
    const retryBtn = document.getElementById('btnRetrySaveMatch');
    if (retryBtn) retryBtn.style.display = 'none';
    const btnRematchReset = document.getElementById('btnResultRematch');
    if (btnRematchReset) {
      btnRematchReset.disabled = false;
      btnRematchReset.textContent = 'Lutar Novamente';
    }
    showScreen('result');

    const payload = {
      match_token,
      rounds_vencidos,
      rounds_perdidos,
      duracao_segundos,
      parries: telemetry.parries,
      checks: telemetry.checks,
      combos: telemetry.combos,
      counters: telemetry.counters,
      dodges: telemetry.dodges,
      perfect_rounds: telemetry.perfect_rounds,
      socos: telemetry.socos,
      chutes: telemetry.chutes,
      joelhos: telemetry.joelhos,
      clinch: telemetry.clinch,
      criticos: telemetry.criticos,
      especiais_usados: telemetry.especiais_usados,
      dano_causado: telemetry.dano_causado
    };
    pendingSavePayload = payload;
    await submitMatchFinalization(payload);
  }

  engineCtrl = window.ArenaEngine.createController({
    showScreen,
    onMatchComplete: handleMatchComplete
  });

  // ---------- Eventos UI ----------
  const syncTitleRockUi = () => {
    const titleToggle = document.getElementById('btnTitleRockToggle');
    if (titleToggle) {
      titleToggle.textContent = Sound8Bit.muted ? '🔇 Música Rock: OFF' : '🎸 Música Rock: ON';
    }
  };

  const syncSoundButtons = () => {
    const label = Sound8Bit.muted ? '🔇 Som: OFF' : '🔊 Som: ON';
    const b1 = document.getElementById('btnSoundToggle');
    const b2 = document.getElementById('btnFightSoundToggle');
    if (b1) {
      b1.innerHTML = Sound8Bit.muted
        ? '🔇<span class="action-lbl"> Som: OFF</span>'
        : '🔊<span class="action-lbl"> Som: ON</span>';
    }
    if (b2) b2.textContent = label;
    syncTitleRockUi();
  };

  const tryUnlockTitleRock = () => {
    if (Sound8Bit.muted || !document.body.classList.contains('is-title')) return;
    if (typeof Sound8Bit.init === 'function') Sound8Bit.init();
    if (!Sound8Bit.isRockPlaying() && typeof Sound8Bit.startRockTheme === 'function') {
      Sound8Bit.startRockTheme();
    }
    setTimeout(syncTitleRockUi, 80);
  };

  const enterArenaFromTitle = () => {
    if (typeof Sound8Bit.init === 'function') Sound8Bit.init();
    if (typeof Sound8Bit.stopRockTheme === 'function') Sound8Bit.stopRockTheme();
    if (!Sound8Bit.muted && typeof Sound8Bit.sfx === 'function') Sound8Bit.sfx('press_start');
    showScreen('lobby');
    syncSoundButtons();
  };

  document.getElementById('screen-title')?.addEventListener('pointerdown', tryUnlockTitleRock);
  document.getElementById('btnEnterArena')?.addEventListener('click', (e) => {
    e.stopPropagation();
    enterArenaFromTitle();
  });
  document.getElementById('btnTitleRockToggle')?.addEventListener('click', (e) => {
    e.stopPropagation();
    Sound8Bit.muted = !Sound8Bit.muted;
    if (Sound8Bit.muted) {
      if (typeof Sound8Bit.stopAllMusic === 'function') Sound8Bit.stopAllMusic();
    } else if (typeof Sound8Bit.startRockTheme === 'function') {
      Sound8Bit.startRockTheme();
    }
    syncSoundButtons();
  });
  document.getElementById('btnBackToTitle')?.addEventListener('click', () => {
    showScreen('title');
    if (!Sound8Bit.muted && typeof Sound8Bit.startRockTheme === 'function') {
      Sound8Bit.startRockTheme();
    }
    syncSoundButtons();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && document.body.classList.contains('is-title')) {
      e.preventDefault();
      enterArenaFromTitle();
    } else if (document.body.classList.contains('is-title')) {
      tryUnlockTitleRock();
    }
  });

  document.getElementById('btnSoundToggle').addEventListener('click', () => {
    Sound8Bit.muted = !Sound8Bit.muted;
    if (Sound8Bit.muted) {
      if (typeof Sound8Bit.stopAllMusic === 'function') Sound8Bit.stopAllMusic();
      else Sound8Bit.stopSarama();
    } else if (engineCtrl?.isFighting()) {
      Sound8Bit.startSarama();
    } else if (document.body.classList.contains('is-title') && typeof Sound8Bit.startRockTheme === 'function') {
      Sound8Bit.startRockTheme();
    }
    syncSoundButtons();
  });
  document.getElementById('btnFightSoundToggle').addEventListener('click', () => {
    Sound8Bit.muted = !Sound8Bit.muted;
    if (Sound8Bit.muted) {
      if (typeof Sound8Bit.stopAllMusic === 'function') Sound8Bit.stopAllMusic();
      else Sound8Bit.stopSarama();
    } else if (engineCtrl?.isFighting()) {
      Sound8Bit.startSarama();
    }
    syncSoundButtons();
  });
  document.getElementById('btnFightExit').addEventListener('click', () => {
    if (engineCtrl) engineCtrl.stopCombat();
    showScreen('lobby');
  });
  document.getElementById('btnRefreshLobby').addEventListener('click', () => loadLobby());
  document.getElementById('btnToggleFighterDrawer')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const drawer = document.getElementById('fighterDetailsDrawer');
    if (!drawer) return;
    const nextOpen = drawer.style.display === 'none';
    drawer.style.display = nextOpen ? 'block' : 'none';
    btn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    btn.textContent = nextOpen ? '📊 OCULTAR FICHA & BÔNUS ▴' : '📊 VER FICHA & BÔNUS ▾';
  });
  document.getElementById('btnToggleRulesTooltip')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const strip = document.getElementById('arenaRulesStrip');
    if (!strip) return;
    const nextOpen = strip.style.display === 'none';
    strip.style.display = nextOpen ? 'block' : 'none';
    btn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
  });

  document.querySelectorAll('[data-lobby-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      activeLobbyTab = btn.getAttribute('data-lobby-tab');
      document.querySelectorAll('[data-lobby-tab]').forEach(b => b.classList.toggle('active', b === btn));
      document.getElementById('tab-desafiar').style.display = activeLobbyTab === 'desafiar' ? 'block' : 'none';
      document.getElementById('tab-revanches').style.display = activeLobbyTab === 'revanches' ? 'block' : 'none';
      document.getElementById('tab-ranking').style.display = activeLobbyTab === 'ranking' ? 'block' : 'none';
      document.getElementById('tab-maestria').style.display = activeLobbyTab === 'maestria' ? 'block' : 'none';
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
  document.getElementById('btnStartBagTraining')?.addEventListener('click', () => {
    startBagTraining();
  });
  document.getElementById('btnStartWeeklyBoss').addEventListener('click', () => {
    prepareVsMatch({ oponente_tipo: 'boss_semanal' });
  });
  document.getElementById('btnStartTower')?.addEventListener('click', () => {
    startTowerRun();
  });
  document.getElementById('btnChallengeBeltHolder')?.addEventListener('click', (e) => {
    const oid = Number(e.currentTarget.getAttribute('data-challenge-id'));
    if (oid > 0) prepareVsMatch({ oponente_tipo: 'aluno', oponente_id: oid });
  });

  document.getElementById('tab-maestria')?.addEventListener('click', (e) => {
    const tBtn = e.target.closest('[data-equip-title]');
    if (tBtn) {
      savePersonalization({ titulo_arena_equipado: tBtn.getAttribute('data-equip-title') });
      return;
    }
    const sBtn = e.target.closest('[data-equip-short]');
    if (sBtn) {
      savePersonalization({ short_equipado: sBtn.getAttribute('data-equip-short') });
      return;
    }
    const rBtn = e.target.closest('[data-equip-stage]');
    if (rBtn) {
      savePersonalization({ ringue_equipado: rBtn.getAttribute('data-equip-stage') });
    }
  });
  document.getElementById('btnSaveVictoryQuote')?.addEventListener('click', () => {
    savePersonalization({});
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
  document.getElementById('towerRankingList')?.addEventListener('error', hideBrokenAvatar, true);
  document.getElementById('beltChampionBanner')?.addEventListener('error', hideBrokenAvatar, true);

  document.getElementById('opponentsList').addEventListener('click', delegateChallenge);
  document.getElementById('revanchesList').addEventListener('click', (e) => {
    const dismissBtn = e.target.closest('[data-dismiss-revanche-id]');
    if (dismissBtn) {
      const pid = Number(dismissBtn.getAttribute('data-dismiss-revanche-id'));
      if (pid > 0) dismissRevancheNotice(pid);
      return;
    }
    delegateChallenge(e);
  });

  document.getElementById('btnVsBack').addEventListener('click', () => showScreen('lobby'));
  document.getElementById('btnStartFightNow').addEventListener('click', () => {
    if (activeMatch && engineCtrl) engineCtrl.startCombat(activeMatch);
  });
  document.getElementById('btnRetrySaveMatch')?.addEventListener('click', async (e) => {
    if (!pendingSavePayload) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '⏳ Salvando...';
    await submitMatchFinalization(pendingSavePayload);
  });
  document.getElementById('btnResultLobby').addEventListener('click', () => { showScreen('lobby'); loadLobby(); });
  document.getElementById('btnResultRematch').addEventListener('click', () => {
    if (lastOpponentUsed) prepareVsMatch(lastOpponentUsed);
    else showScreen('lobby');
  });

  showScreen('title');
  if (!Sound8Bit.muted && typeof Sound8Bit.startRockTheme === 'function') {
    Sound8Bit.startRockTheme();
  }
  syncSoundButtons();
  loadLobby();
})();
