(() => {
  const { haptic, Sound8Bit } = window.ArenaSound || {
    haptic: () => {},
    Sound8Bit: { sfx: () => {}, startSarama: () => {}, stopSarama: () => {}, init: () => {} }
  };
  const { drawPixelFighter } = window.ArenaSprites || { drawPixelFighter: () => {} };

  const ATTACK_DEFS = {
    jab: { label: 'SOCO', dmg: 9, cost: 10, range: 92, windup: 0.10, active: 0.10, recovery: 0.14, hitY: 'high', guardDmg: 4, knockback: 130, hitstop: 0.042, shake: 3 },
    cross: { label: 'DIRETO', dmg: 13, cost: 14, range: 100, windup: 0.12, active: 0.11, recovery: 0.17, hitY: 'high', guardDmg: 7, knockback: 200, hitstop: 0.055, shake: 5 },
    elbow: { label: 'COTOVELO', dmg: 14, cost: 15, range: 74, windup: 0.09, active: 0.11, recovery: 0.16, hitY: 'high', guardDmg: 12, knockback: 150, hitstop: 0.060, shake: 6 },
    kick: { label: 'CHUTE', dmg: 16, cost: 19, range: 122, windup: 0.18, active: 0.12, recovery: 0.22, hitY: 'low', guardDmg: 9, knockback: 260, hitstop: 0.068, shake: 7 },
    high_kick: { label: 'CHUTE ALTO', dmg: 21, cost: 22, range: 118, windup: 0.23, active: 0.12, recovery: 0.25, hitY: 'high', guardDmg: 14, knockback: 310, hitstop: 0.080, shake: 9 },
    teep: { label: 'TEEP', dmg: 8, cost: 12, range: 128, windup: 0.12, active: 0.11, recovery: 0.17, hitY: 'mid', guardDmg: 6, knockback: 460, hitstop: 0.055, shake: 5 },
    knee: { label: 'JOELHO', dmg: 19, cost: 24, range: 90, windup: 0.20, active: 0.12, recovery: 0.24, hitY: 'mid', guardDmg: 16, knockback: 220, hitstop: 0.072, shake: 8 },
    special: { label: 'ESPECIAL!', dmg: 30, cost: 0, range: 152, windup: 0.22, active: 0.18, recovery: 0.28, hitY: 'mid', guardDmg: 24, knockback: 380, hitstop: 0.095, shake: 11 }
  };

  function makeFighterActor(profile, side, startX) {
    const cs = profile.combat_stats;
    const rawSpecials = Array.isArray(profile.especiais_disponiveis) && profile.especiais_disponiveis.length > 0
      ? profile.especiais_disponiveis
      : [profile.especial_assinatura || { id: 'tiger_strike', nome: 'Golpe do Tigre', nome_curto: 'TIGRE', cor: '#ffe34d', origem: 'arquetipo' }];
    return {
      profile,
      side,
      x: startX,
      y: 445,
      vx: 0,
      vy: 0,
      dir: side === 'player' ? 1 : -1,
      hp: cs.maxHp,
      maxHp: cs.maxHp,
      stamina: cs.maxStamina,
      maxStamina: cs.maxStamina,
      special: 0,
      specials: rawSpecials,
      selectedSpecialIdx: 0,
      activeSpecialMove: null,
      specialComboQueue: [],
      specialComboTotalHits: 1,
      specialComboHitIndex: 0,
      pose: 'idle',
      poseTimer: 0,
      attackType: null,
      attackPhase: null,
      attackElapsed: 0,
      attackWindup: 0,
      attackActive: 0,
      attackDuration: 0,
      attackHitDone: false,
      comboBonus: 0,
      comboStep: 0,
      comboWindowTimer: 0,
      isExhausted: false,
      sweatTimer: 0,
      checkTimer: 0,
      dashTimer: 0,
      dashCooldown: 0,
      dashInvulnTimer: 0,
      guardBrokenTimer: 0,
      cooldown: 0,
      guardStartMs: 0,
      wasGuarding: false,
      parryCounterUntil: 0,
      stunTimer: 0,
      hurtTimer: 0,
      roundsWon: 0,
      telegraphTimer: 0,
      queuedAiAction: null,
      aiGuardHoldTimer: 0,
      aiGuardEvaluatedAtk: null,
      enraged: false
    };
  }

  function isShadowMasterProfile(profile = {}) {
    if (!profile) return false;
    if (Boolean(profile.is_boss_semanal)) return true;
    const nome = String(profile.nome_curto || profile.nome_completo || '');
    return /sombra/i.test(nome);
  }

  function resolveOpponentCornerPalette(playerProfile = {}, enemyProfile = {}) {
    if (isShadowMasterProfile(enemyProfile)) {
      return {
        luvaCor: '#991b1b',
        shortEstilo: 'preto_ouro',
        prajiedCor: '#dc2626',
        prajiedCorSec: '#f5b800'
      };
    }
    const pGlove = String(playerProfile?.luva_cor || '#e62429').trim().toLowerCase();
    const eGlove = String(enemyProfile?.luva_cor || '#e62429').trim().toLowerCase();
    const pShort = String(playerProfile?.short_equipado || 'padrao').trim().toLowerCase();
    const eShort = String(enemyProfile?.short_equipado || 'padrao').trim().toLowerCase();

    const sameGlove = pGlove === eGlove;
    const sameShort = pShort === eShort;
    if (!sameGlove && !sameShort) {
      return {
        luvaCor: enemyProfile?.luva_cor || '#2563eb',
        shortEstilo: enemyProfile?.short_equipado || 'padrao'
      };
    }
    const isPBlue = pGlove === '#2563eb' || pGlove === '#1d4ed8' || pGlove === '#3b82f6';
    return {
      luvaCor: sameGlove ? (isPBlue ? '#e62429' : '#2563eb') : (enemyProfile?.luva_cor || '#2563eb'),
      shortEstilo: sameShort ? (pShort === 'tailandes' ? 'preto_ouro' : 'tailandes') : (enemyProfile?.short_equipado || 'padrao')
    };
  }

  function drawPixelBandedBackdrop(ctx, viewW, viewH, stageId) {
    const palettes = stageId === 'lumpinee'
      ? ['#0d0618', '#150929', '#1f0d3d', '#2b1050', '#180828', '#090411']
      : (stageId === 'templo'
        ? ['#0f1438', '#1f2354', '#4d2647', '#7c2d12', '#522112', '#171211']
        : ['#070b1a', '#0c132d', '#111c40', '#162554', '#0f1838', '#060914']);
    const bandH = Math.max(24, Math.ceil(viewH / palettes.length / 6) * 6);
    for (let i = 0; i < palettes.length; i++) {
      ctx.fillStyle = palettes[i];
      ctx.fillRect(0, i * bandH, viewW, bandH + 2);
    }
  }

  function drawPixelSpotlight(ctx, topX, topY, bottomY, halfSpan, mainColor, ditherColor) {
    const step = 10;
    const totalH = Math.max(step, bottomY - topY);
    for (let dy = 0; dy < totalH; dy += step) {
      const t = dy / totalH;
      const halfW = Math.round(14 + t * halfSpan);
      const y = Math.round(topY + dy);
      ctx.fillStyle = mainColor;
      ctx.fillRect(Math.round(topX - halfW + 10), y, Math.max(8, (halfW - 10) * 2), step);
      // Borda com dithering em blocos pixelados (sem triângulo liso)
      ctx.fillStyle = ditherColor;
      for (let sx = -halfW; sx <= halfW; sx += 12) {
        if (Math.abs(sx) > halfW - 22 && (((dy / step) + Math.floor(sx / 12)) % 2 === 0)) {
          ctx.fillRect(Math.round(topX + sx), y, 6, step - 2);
        }
      }
    }
  }

  function drawArenaStadiumStage(ctx, stageId, WORLD_FLOOR_Y, animT, crowdFlashTimer, ropeBounce = 0) {
    const isLumpinee = stageId === 'lumpinee';
    const isTemplo = stageId === 'templo';

    // 1. Teto / Estrutura de Estádio ou Céu Templo em Pixel Art
    if (isTemplo) {
      // Sol pixelado escalonado atrás do pagode
      const sunX = 480;
      const sunY = WORLD_FLOOR_Y - 190;
      const sunColor = crowdFlashTimer > 0 ? 'rgba(253, 224, 71, 0.36)' : 'rgba(251, 191, 36, 0.24)';
      ctx.fillStyle = sunColor;
      ctx.fillRect(sunX - 54, sunY - 42, 108, 84);
      ctx.fillRect(sunX - 42, sunY - 54, 84, 108);
      ctx.fillStyle = 'rgba(254, 240, 138, 0.26)';
      ctx.fillRect(sunX - 30, sunY - 30, 60, 60);

      // Nuvens em blocos 8-bit lentas
      const cloudShift = Math.round((animT * 6) % 180);
      [140, 740].forEach((cx, idx) => {
        const xPos = cx + (idx === 0 ? cloudShift * 0.2 : -cloudShift * 0.15);
        ctx.fillStyle = 'rgba(254, 215, 170, 0.14)';
        ctx.fillRect(Math.round(xPos), 124 + idx * 18, 96, 14);
        ctx.fillRect(Math.round(xPos + 18), 112 + idx * 18, 56, 12);
      });

      // Silhueta pixelada de pagode tailandês no centro
      ctx.fillStyle = '#1f1614';
      ctx.fillRect(422, WORLD_FLOOR_Y - 134, 116, 134);
      ctx.fillRect(390, WORLD_FLOOR_Y - 102, 180, 16);
      ctx.fillRect(408, WORLD_FLOOR_Y - 142, 144, 14);
      ctx.fillRect(444, WORLD_FLOOR_Y - 166, 72, 24);
      ctx.fillRect(468, WORLD_FLOOR_Y - 188, 24, 22);
      ctx.fillStyle = '#b45309';
      ctx.fillRect(476, WORLD_FLOOR_Y - 198, 8, 12);
    } else {
      // Vigas metálicas superiores + refletores pixelados
      ctx.fillStyle = '#090d16';
      ctx.fillRect(-180, 56, 1320, 20);
      ctx.fillStyle = '#1e293b';
      for (let tx = -140; tx <= 1060; tx += 64) {
        ctx.fillRect(tx, 76, 8, 24);
        ctx.fillRect(tx + 8, 82, 48, 6);
      }
      // Holofotes pixelados com dithering
      const spotMain = isLumpinee
        ? (crowdFlashTimer > 0 ? 'rgba(250, 204, 21, 0.14)' : 'rgba(236, 72, 153, 0.08)')
        : (crowdFlashTimer > 0 ? 'rgba(255, 227, 77, 0.13)' : 'rgba(56, 189, 248, 0.07)');
      const spotEdge = isLumpinee ? 'rgba(244, 114, 182, 0.05)' : 'rgba(56, 189, 248, 0.04)';
      drawPixelSpotlight(ctx, 220, 96, WORLD_FLOOR_Y - 56, 155, spotMain, spotEdge);
      drawPixelSpotlight(ctx, 740, 96, WORLD_FLOOR_Y - 56, 155, spotMain, spotEdge);

      [220, 480, 740].forEach((lx) => {
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(lx - 20, 84, 40, 12);
        ctx.fillStyle = isLumpinee ? '#fde047' : '#e0f2fe';
        ctx.fillRect(lx - 12, 94, 24, 5);
      });

      // Placar suspenso / Faixas de academia ao fundo
      ctx.fillStyle = '#0b0e17';
      ctx.fillRect(364, 124, 232, 50);
      ctx.strokeStyle = isLumpinee ? '#facc15' : '#e62429';
      ctx.lineWidth = 3;
      ctx.strokeRect(364, 124, 232, 50);
      ctx.font = 'bold 20px VT323, monospace';
      ctx.fillStyle = isLumpinee ? '#fde047' : '#f8fafc';
      ctx.textAlign = 'center';
      ctx.fillText(isLumpinee ? 'LUMPINEE STADIUM • BANGKOK' : 'PRO COMBATE • ARENA MUAY THAI', 480, 146);
      ctx.font = 'bold 15px VT323, monospace';
      ctx.fillStyle = isLumpinee ? '#f472b6' : '#f5b800';
      ctx.fillText(isLumpinee ? 'THAI BOXING CHAMPIONSHIP' : 'MUAY THAI TRADICIONAL 8-BIT', 480, 165);

      // Bandeiras tailandesas pixeladas nos cantos superiores
      [148, 780].forEach((fx) => {
        ctx.fillStyle = '#dc2626'; ctx.fillRect(fx, 134, 32, 4);
        ctx.fillStyle = '#f8fafc'; ctx.fillRect(fx, 138, 32, 4);
        ctx.fillStyle = '#1d4ed8'; ctx.fillRect(fx, 142, 32, 8);
        ctx.fillStyle = '#f8fafc'; ctx.fillRect(fx, 150, 32, 4);
        ctx.fillStyle = '#dc2626'; ctx.fillRect(fx, 154, 32, 4);
      });
    }

    // 2. Arquibancada & Plateia Pixel Art Variada em 2 Planos (fim dos retângulos idênticos)
    const crowdBaseY = WORLD_FLOOR_Y - 56;
    ctx.fillStyle = isTemplo ? '#1a110d' : '#090d18';
    ctx.fillRect(-200, crowdBaseY - 72, 1360, 74);

    const shirtBack = isLumpinee ? ['#311b4e', '#4c1d59', '#3f2e18'] : ['#182238', '#242b3d', '#2b1d28'];
    const shirtFront = isLumpinee
      ? ['#9d174d', '#b45309', '#4338ca', '#1e293b', '#854d0e']
      : (isTemplo ? ['#7c2d12', '#78350f', '#334155', '#57534e'] : ['#1e293b', '#7f1d1d', '#1e3a8a', '#334155', '#854d0e']);
    const skinCrowd = ['#cc8b65', '#ba7a49', '#e2b28e', '#844c22'];
    const crowdFreq = crowdFlashTimer > 0 ? 16 : 3.2;
    const crowdAmp = crowdFlashTimer > 0 ? 7 : 2;

    // Fileira traseira (silhuetas menores e dessaturadas)
    for (let idx = 0; idx < 38; idx++) {
      const cx = -110 + idx * 32 + ((idx * 7) % 9);
      const hVar = (idx * 13) % 7;
      const bounce = Math.round(Math.abs(Math.sin(animT * crowdFreq + idx * 0.9)) * (crowdAmp * 0.7));
      ctx.fillStyle = shirtBack[idx % shirtBack.length];
      ctx.fillRect(cx, crowdBaseY - 46 - hVar - bounce, 20, 44);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(cx + 4, crowdBaseY - 56 - hVar - bounce, 12, 10);
    }

    // Fileira dianteira (variada + braços erguidos e flashes de câmera)
    for (let idx = 0; idx < 32; idx++) {
      const cx = -96 + idx * 36 + ((idx * 11) % 10);
      const hVar = (idx * 17) % 10;
      const wVar = (idx % 3) * 2;
      const bounce = Math.round(Math.abs(Math.sin(animT * crowdFreq + idx * 1.3)) * crowdAmp);
      const topY = crowdBaseY - 34 - hVar - bounce;

      // Tronco
      ctx.fillStyle = shirtFront[idx % shirtFront.length];
      ctx.fillRect(cx, topY, 22 + wVar, 36 + hVar);
      // Braço erguido em comemoração
      if (crowdFlashTimer > 0 && idx % 2 === 0) {
        ctx.fillRect(cx - 4, topY - 12, 4, 16);
        ctx.fillRect(cx + 22 + wVar, topY - 10, 4, 14);
      }
      // Cabeça + cabelo/boné
      const headW = 12;
      const headX = cx + Math.round((22 + wVar - headW) / 2);
      ctx.fillStyle = skinCrowd[idx % skinCrowd.length];
      ctx.fillRect(headX, topY - 12, headW, 11);
      ctx.fillStyle = idx % 5 === 0 ? '#e62429' : (idx % 7 === 0 ? '#f5b800' : '#0b0d14');
      ctx.fillRect(headX - 1, topY - 14, headW + 2, 4);
    }

    // Flashes pixelados de câmera na arquibancada
    for (let f = 0; f < 4; f++) {
      const pulse = Math.sin(animT * (crowdFlashTimer > 0 ? 18 : 5.5) + f * 2.1);
      if (pulse > (crowdFlashTimer > 0 ? 0.55 : 0.94)) {
        const fx = 90 + ((f * 237 + Math.floor(animT * 2) * 53) % 780);
        const fy = crowdBaseY - 48 - (f % 3) * 14;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(fx - 2, fy - 6, 4, 12);
        ctx.fillRect(fx - 6, fy - 2, 12, 4);
      }
    }

    // 3. Ringue 2.5D em Perspectiva (Lona Clara Dessaturada + Saia/Apron)
    const matTopY = WORLD_FLOOR_Y - 56;
    const matBotY = WORLD_FLOOR_Y + 26;
    const matTopFill = isTemplo ? '#9a7b56' : (isLumpinee ? '#8f84ab' : '#96a5ba');
    const matHighlight = isTemplo ? '#b8986e' : (isLumpinee ? '#aca0c9' : '#b2c0d4');
    const matShade = isTemplo ? '#785d3d' : (isLumpinee ? '#6d6287' : '#74849c');

    ctx.fillStyle = matTopFill;
    ctx.beginPath();
    ctx.moveTo(48, matTopY);
    ctx.lineTo(912, matTopY);
    ctx.lineTo(1060, matBotY);
    ctx.lineTo(-100, matBotY);
    ctx.closePath();
    ctx.fill();

    // Faixa traseira sombreada e borda frontal iluminada da lona
    ctx.fillStyle = matShade;
    ctx.fillRect(48, matTopY, 864, 8);
    ctx.fillStyle = matHighlight;
    ctx.fillRect(-100, matBotY - 6, 1160, 6);

    // Linhas discretas de costura/painéis da lona em perspectiva
    ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
    ctx.fillRect(24, WORLD_FLOOR_Y - 14, 912, 2);
    [-220, 0, 220].forEach((offset) => {
      ctx.fillRect(480 + offset, matTopY + 8, 3, matBotY - matTopY - 12);
    });

    // Emblema sutil no centro da lona
    ctx.fillStyle = isLumpinee ? 'rgba(112, 26, 117, 0.22)' : (isTemplo ? 'rgba(120, 53, 15, 0.22)' : 'rgba(15, 23, 42, 0.16)');
    ctx.fillRect(410, WORLD_FLOOR_Y - 30, 140, 28);
    ctx.strokeStyle = isLumpinee ? 'rgba(250, 204, 21, 0.35)' : 'rgba(230, 36, 41, 0.28)';
    ctx.lineWidth = 2;
    ctx.strokeRect(410, WORLD_FLOOR_Y - 30, 140, 28);

    // Saia (apron) abaixo da lona com letreiro nítido
    const apronBg = isTemplo ? '#451a03' : (isLumpinee ? '#23123d' : '#0f172a');
    const apronTrim = isTemplo ? '#d97706' : (isLumpinee ? '#facc15' : '#e62429');
    ctx.fillStyle = apronBg;
    ctx.fillRect(-200, matBotY, 1360, 520);
    ctx.fillStyle = apronTrim;
    ctx.fillRect(-200, matBotY, 1360, 6);
    ctx.fillStyle = '#090b10';
    ctx.fillRect(-200, matBotY + 6, 1360, 4);
    ctx.font = 'bold 26px VT323, monospace';
    ctx.fillStyle = 'rgba(248, 250, 252, 0.36)';
    ctx.textAlign = 'center';
    const matLabel = isLumpinee ? 'LUMPINEE STADIUM 8-BIT' : (isTemplo ? 'MUAY THAI TEMPLE' : 'PRO COMBATE MUAY THAI');
    ctx.fillText(matLabel, 480, matBotY + 38);

    // 4. Postes + Corner Pads (Vermelho Esq / Azul Dir) + Tensores + Cordas 3D
    const ropeTopY = WORLD_FLOOR_Y - 146;
    const ropeMidY = WORLD_FLOOR_Y - 108;
    const ropeBotY = WORLD_FLOOR_Y - 70;
    const rb = Math.round(ropeBounce || 0);

    // Postes metálicos e protetores acolchoados
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(36, ropeTopY - 20, 14, matBotY - (ropeTopY - 20));
    ctx.fillRect(910, ropeTopY - 20, 14, matBotY - (ropeTopY - 20));
    // Corner Pad Esquerdo (Canto Vermelho P1)
    ctx.fillStyle = '#e62429';
    ctx.fillRect(33, ropeTopY - 6, 20, 108);
    ctx.fillStyle = '#f87171';
    ctx.fillRect(35, ropeTopY - 4, 5, 104);
    // Corner Pad Direito (Canto Azul P2)
    ctx.fillStyle = isTemplo ? '#d97706' : '#2563eb';
    ctx.fillRect(907, ropeTopY - 6, 20, 108);
    ctx.fillStyle = isTemplo ? '#fbbf24' : '#60a5fa';
    ctx.fillRect(909, ropeTopY - 4, 5, 104);

    // Tensores (turnbuckles) e cordas pixeladas com luz + sombra
    const ropeSpecs = [
      { y: ropeTopY + rb, main: isLumpinee ? '#facc15' : '#dc2626', light: '#fca5a5', shadow: '#7f1d1d' },
      { y: ropeMidY - Math.round(rb * 0.5), main: '#f1f5f9', light: '#ffffff', shadow: '#94a3b8' },
      { y: ropeBotY + rb, main: isTemplo ? '#f59e0b' : '#2563eb', light: '#93c5fd', shadow: '#1e3a8a' }
    ];
    ropeSpecs.forEach((rp) => {
      // Tensores nos cantos
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(50, rp.y - 2, 12, 8);
      ctx.fillRect(898, rp.y - 2, 12, 8);
      // Fio principal da corda com profundidade 3D
      ctx.fillStyle = rp.light;
      ctx.fillRect(60, rp.y - 1, 840, 2);
      ctx.fillStyle = rp.main;
      ctx.fillRect(60, rp.y + 1, 840, 3);
      ctx.fillStyle = rp.shadow;
      ctx.fillRect(60, rp.y + 4, 840, 2);
    });
  }

  function drawGymStage(ctx, WORLD_FLOOR_Y, animT, flashTimer) {
    // Parede de tijolos escuros da Academia PRO COMBATE
    ctx.fillStyle = '#12151f';
    ctx.fillRect(-200, -40, 1360, WORLD_FLOOR_Y + 45);
    ctx.fillStyle = '#191e2c';
    for (let row = 0; row < 12; row++) {
      const by = 92 + row * 28;
      const shift = (row % 2) * 26;
      for (let bx = -180 + shift; bx <= 1120; bx += 52) {
        ctx.fillRect(bx, by, 46, 22);
      }
    }

    // Viga de aço do teto (onde ficam pendurados os sacos e lâmpadas)
    ctx.fillStyle = '#090b10';
    ctx.fillRect(-200, 74, 1360, 26);
    ctx.fillStyle = '#334155';
    ctx.fillRect(-200, 96, 1360, 6);

    // Luminárias de teto com fachos de luz sobre a área de treino
    [220, 480, 740].forEach((lx) => {
      const glowAlpha = flashTimer > 0 ? 0.16 : 0.08;
      ctx.fillStyle = `rgba(253, 224, 71, ${glowAlpha})`;
      ctx.beginPath();
      ctx.moveTo(lx - 18, 108);
      ctx.lineTo(lx - 135, WORLD_FLOOR_Y);
      ctx.lineTo(lx + 135, WORLD_FLOOR_Y);
      ctx.lineTo(lx + 18, 108);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#0f172a';
      ctx.fillRect(lx - 22, 98, 44, 10);
      ctx.fillStyle = '#fde047';
      ctx.fillRect(lx - 14, 106, 28, 4);
    });

    // Espelho grande de treino na parede esquerda + suporte de luvas
    ctx.fillStyle = '#334155';
    ctx.fillRect(70, 165, 190, 175);
    ctx.fillStyle = '#0b1324';
    ctx.fillRect(78, 173, 174, 159);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.beginPath();
    ctx.moveTo(92, 330);
    ctx.lineTo(140, 175);
    ctx.lineTo(175, 175);
    ctx.lineTo(128, 330);
    ctx.closePath();
    ctx.fill();

    // Suporte com luvas e faixas penduradas
    ctx.fillStyle = '#475569';
    ctx.fillRect(285, 250, 78, 10);
    ['#e62429', '#38bdf8', '#f5b800'].forEach((col, i) => {
      ctx.fillStyle = col;
      ctx.fillRect(294 + i * 22, 260, 14, 18);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(296 + i * 22, 274, 10, 4);
    });

    // Banner central da Academia PRO COMBATE + bandeira estilizada do Muay Thai
    ctx.fillStyle = '#090b10';
    ctx.fillRect(350, 134, 260, 62);
    ctx.strokeStyle = '#e62429';
    ctx.lineWidth = 3;
    ctx.strokeRect(350, 134, 260, 62);
    ctx.font = 'bold 24px VT323, monospace';
    ctx.fillStyle = '#f5b800';
    ctx.textAlign = 'center';
    ctx.fillText('ACADEMIA PRO COMBATE', 480, 162);
    ctx.font = 'bold 17px VT323, monospace';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText('MUAY THAI • TREINO DE SACO', 480, 184);

    // Sacos de fundo em silhueta na lateral direita para compor a academia
    [765, 845].forEach((bx, idx) => {
      const sway = Math.sin(animT * 1.4 + idx) * 2;
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(bx - 2, 102, 4, 52);
      ctx.fillStyle = idx === 0 ? '#1f2433' : '#261820';
      ctx.fillRect(bx - 18 + sway, 154, 36, 136);
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fillRect(bx - 12 + sway, 162, 6, 118);
    });

    // Tatame quadriculado EVA da Academia (preto/cinza/vermelho)
    ctx.fillStyle = '#181c28';
    ctx.fillRect(-200, WORLD_FLOOR_Y, 1360, 560);
    for (let tx = -160; tx <= 1080; tx += 80) {
      ctx.fillStyle = (Math.abs(Math.floor(tx / 80)) % 2 === 0) ? '#261217' : '#1b2232';
      ctx.fillRect(tx, WORLD_FLOOR_Y, 78, 42);
    }
    ctx.fillStyle = '#e62429';
    ctx.fillRect(-200, WORLD_FLOOR_Y, 1360, 6);
    ctx.font = 'bold 24px VT323, monospace';
    ctx.fillStyle = 'rgba(248, 250, 252, 0.28)';
    ctx.textAlign = 'center';
    ctx.fillText('ÁREA DE TREINO • SACO DE PANCADAS', 480, WORLD_FLOOR_Y + 72);
  }

  function drawHeavyPunchingBag(ctx, bagState, WORLD_FLOOR_Y) {
    const anchorX = bagState.x;
    const pivotY = bagState.pivotY;
    const bagTopOffset = 72;
    const bagH = 212;
    const bagW = 70 + Math.round(bagState.squish * 6);
    const swayEndX = anchorX + Math.sin(bagState.angle) * (bagTopOffset + bagH * 0.55);

    // Sombra no tatame acompanha o pêndulo do saco
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.fillRect(Math.round(swayEndX - 34), WORLD_FLOOR_Y - 4, 68, 10);

    // Suporte fixo na viga do teto
    ctx.fillStyle = '#475569';
    ctx.fillRect(anchorX - 14, pivotY - 14, 28, 14);
    ctx.fillStyle = '#f5b800';
    ctx.fillRect(anchorX - 5, pivotY - 4, 10, 8);

    ctx.save();
    ctx.translate(anchorX, pivotY);
    ctx.rotate(bagState.angle);

    // Correntes de aço em 3 pontos
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(-20, bagTopOffset);
    ctx.moveTo(0, 0); ctx.lineTo(0, bagTopOffset);
    ctx.moveTo(0, 0); ctx.lineTo(20, bagTopOffset);
    ctx.stroke();

    // Corpo do saco pesado de couro pixelado
    const bx = -Math.round(bagW / 2);
    const by = bagTopOffset;
    const isFlash = bagState.flashTimer > 0;
    ctx.fillStyle = '#090b10';
    ctx.fillRect(bx - 3, by - 3, bagW + 6, bagH + 6);
    ctx.fillStyle = isFlash ? '#fde047' : '#181a24';
    ctx.fillRect(bx, by, bagW, bagH);

    if (!isFlash) {
      // Faixa vermelha + dourada PRO COMBATE no centro do saco
      ctx.fillStyle = '#991b1b';
      ctx.fillRect(bx, by + 18, bagW, 32);
      ctx.fillStyle = '#e62429';
      ctx.fillRect(bx + 4, by + 22, bagW - 8, 22);
      ctx.fillStyle = '#f5b800';
      ctx.fillRect(bx, by + 50, bagW, 4);
      // Sombreamento lateral e brilho do couro
      ctx.fillStyle = 'rgba(0,0,0,0.34)';
      ctx.fillRect(bx + bagW - 14, by, 14, bagH);
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      ctx.fillRect(bx + 6, by + 6, 8, bagH - 12);
      // Costuras e alvo de impacto central
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(-10, by + 94, 20, 4);
      ctx.fillRect(-4, by + 88, 8, 16);
      ctx.font = 'bold 20px VT323, monospace';
      ctx.fillStyle = '#f5b800';
      ctx.textAlign = 'center';
      ctx.fillText('PRO', 0, by + 40);
    }

    ctx.restore();
  }

  function createController({ showScreen, onMatchComplete }) {
    const inputState = { left: false, right: false, guard: false };
    const arenaAnalog = {
      active: false,
      pointerId: null,
      x: 0,
      y: 0,
      jumpConsumed: false,
      lastReleaseMs: 0,
      lastTapDir: 0,
      flickConsumed: false
    };
    let fightInstance = null;
    let rafId = null;

    const arenaAnalogBase = document.getElementById('arenaAnalogBase');
    const arenaAnalogKnob = document.getElementById('arenaAnalogKnob');
    const arenaDirUp = document.getElementById('arenaDirUp');
    const arenaDirDown = document.getElementById('arenaDirDown');
    const arenaDirLeft = document.getElementById('arenaDirLeft');
    const arenaDirRight = document.getElementById('arenaDirRight');
    const fightScreenEl = document.getElementById('screen-fight');
    const arenaSpecialTrayEl = document.getElementById('arenaSpecialTray');
    const btnSpecialTouchEl = document.getElementById('btnSpecialTouch');
    const arenaTrainingBarEl = document.getElementById('arenaTrainingBar');
    const btnTrainingFillSpecialEl = document.getElementById('btnTrainingFillSpecial');
    const btnTrainingAutoSpecEl = document.getElementById('btnTrainingAutoSpec');
    const btnTrainingMovesToggleEl = document.getElementById('btnTrainingMovesToggle');
    const arenaTrainingMovesPanelEl = document.getElementById('arenaTrainingMovesPanel');

    function updateArenaAnalogVisual(nx, ny, maxTravel) {
      if (arenaAnalogKnob) {
        const px = Math.round(nx * maxTravel);
        const py = Math.round(ny * maxTravel);
        arenaAnalogKnob.style.transform = `translate3d(${px}px, ${py}px, 0)`;
      }
      if (arenaDirLeft) arenaDirLeft.classList.toggle('active', arenaAnalog.active && nx < -0.20);
      if (arenaDirRight) arenaDirRight.classList.toggle('active', arenaAnalog.active && nx > 0.20);
      if (arenaDirUp) arenaDirUp.classList.toggle('active', arenaAnalog.active && ny < -0.45);
      if (arenaDirDown) arenaDirDown.classList.toggle('active', arenaAnalog.active && ny > 0.45);
    }

    function resetArenaAnalog() {
      arenaAnalog.active = false;
      arenaAnalog.pointerId = null;
      arenaAnalog.x = 0;
      arenaAnalog.y = 0;
      arenaAnalog.jumpConsumed = false;
      updateArenaAnalogVisual(0, 0, 0);
    }

    function resetArenaControls() {
      inputState.left = false;
      inputState.right = false;
      inputState.guard = false;
      resetArenaAnalog();
      document.querySelectorAll('.arcade-btn.is-down').forEach(b => b.classList.remove('is-down'));
    }

    function clearSpecialTrayUi() {
      if (arenaSpecialTrayEl) {
        arenaSpecialTrayEl.style.display = 'none';
        arenaSpecialTrayEl.textContent = '';
      }
      if (btnSpecialTouchEl) {
        const smallEl = btnSpecialTouchEl.querySelector('small');
        if (smallEl) smallEl.textContent = '[Esp]';
      }
      if (arenaTrainingBarEl) arenaTrainingBarEl.style.display = 'none';
      if (arenaTrainingMovesPanelEl) {
        arenaTrainingMovesPanelEl.style.display = 'none';
        arenaTrainingMovesPanelEl.textContent = '';
      }
    }

    function stopCombat() {
      Sound8Bit.stopSarama();
      if (fightInstance && typeof fightInstance.destroy === 'function') {
        fightInstance.destroy();
      }
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      fightInstance = null;
      clearSpecialTrayUi();
      resetArenaControls();
    }

    function startCombat(activeMatch) {
      if (!activeMatch) return;
      stopCombat();
      showScreen('fight');
      Sound8Bit.sfx('bell');
      Sound8Bit.startSarama();

      const stageWrap = document.getElementById('fightStageWrap');
      const canvas = document.getElementById('fightCanvas');
      const ctx = canvas.getContext('2d');
      const WORLD_FLOOR_Y = 445;
      let viewW = 960;
      let viewH = 540;
      let isPortrait = false;
      let smoothCamX = 480;
      let smoothCamZoom = 1;

      const syncCanvasResolution = () => {
        const rect = stageWrap ? stageWrap.getBoundingClientRect() : { width: window.innerWidth, height: window.innerHeight };
        const cw = Math.max(240, rect.width || window.innerWidth || 960);
        const ch = Math.max(240, rect.height || window.innerHeight || 540);
        const ratio = cw / ch;

        if (ch > cw) {
          isPortrait = true;
          viewW = 540;
          viewH = Math.max(540, Math.min(1300, Math.round(540 * (ch / cw))));
        } else {
          isPortrait = false;
          if (ratio >= 16 / 9) {
            viewH = 540;
            viewW = Math.min(1280, Math.round(540 * ratio));
          } else {
            viewW = 960;
            viewH = Math.max(540, Math.min(960, Math.round(960 * (ch / cw))));
          }
        }

        if (canvas.width !== viewW) canvas.width = viewW;
        if (canvas.height !== viewH) canvas.height = viewH;
      };

      syncCanvasResolution();
      window.addEventListener('resize', syncCanvasResolution);
      window.addEventListener('orientationchange', syncCanvasResolution);

      const isTrainingMode = Boolean(activeMatch.is_training);
      const P = makeFighterActor(activeMatch.player, 'player', isTrainingMode ? 380 : 250);
      if (typeof activeMatch.startHpRatio === 'number' && activeMatch.startHpRatio > 0 && activeMatch.startHpRatio <= 1) {
        P.hp = Math.max(10, Math.round(P.maxHp * activeMatch.startHpRatio));
      }
      const E = makeFighterActor(activeMatch.opponent, 'enemy', isTrainingMode ? 620 : 710);
      const bagState = {
        x: 620,
        pivotY: 98,
        angle: 0,
        angularVel: 0,
        squish: 0,
        flashTimer: 0
      };
      const trainingStats = {
        currentHits: 0,
        maxHits: 0,
        comboDamage: 0,
        totalDamage: 0,
        lastMove: 'PRONTO',
        hitResetTimer: 0,
        elapsedSec: 0,
        autoFillSpecial: true,
        autoFillTimer: 0
      };
      if (isTrainingMode) {
        P.special = 100;
      }

      const renderTrainingMovesList = () => {
        if (!arenaTrainingMovesPanelEl) return;
        arenaTrainingMovesPanelEl.textContent = '';
        const addHeading = (txt) => {
          const h = document.createElement('div');
          h.className = 'training-moves-heading';
          h.textContent = txt;
          arenaTrainingMovesPanelEl.appendChild(h);
        };
        const addRow = (name, keys) => {
          const row = document.createElement('div');
          row.className = 'training-move-row';
          const n = document.createElement('span');
          n.className = 'training-move-name';
          n.textContent = name;
          const k = document.createElement('span');
          k.className = 'training-move-keys';
          k.textContent = keys;
          row.appendChild(n);
          row.appendChild(k);
          arenaTrainingMovesPanelEl.appendChild(row);
        };
        addHeading('🥊 GOLPES & COMBO BASE');
        addRow('Jab (Soco Rápido)', 'J / SOCO');
        addRow('Direto (Sequência)', 'J → J');
        addRow('Cotovelada Curta', 'PERTO + J');
        addRow('Chute Circular', 'K / CHUTE');
        addRow('Teep (Frontal)', '◀ + K');
        addRow('Chute Alto (Cabeça)', '▶ + K');
        addRow('Joelhada Pesada', 'L / JOELHO');
        addRow('Combo 1-2-Chute', 'J → J → K');
        addRow('Esquiva / Pular / Guarda', '2x ◀/▶ • ▲ • ▼');
        addHeading('🔥 SEUS ESPECIAIS DESBLOQUEADOS');
        P.specials.forEach((sp, idx) => {
          const seq = sp.sequencia_label ? ` (${sp.sequencia_label})` : '';
          addRow(`${sp.nome || 'Especial'}${seq}`, `TECLA ${idx + 1} / ESP`);
        });
      };

      const onFillSpecialClick = () => {
        if (!isTrainingMode) return;
        Sound8Bit.init();
        P.special = 100;
        Sound8Bit.sfx('parry');
        addFloat(P.x, P.y - 145, 'ESPECIAL 100%!', '#ffe34d');
      };
      const onToggleAutoSpec = () => {
        if (!isTrainingMode || !btnTrainingAutoSpecEl) return;
        trainingStats.autoFillSpecial = !trainingStats.autoFillSpecial;
        btnTrainingAutoSpecEl.textContent = trainingStats.autoFillSpecial ? '♻️ Esp. Infinito: ON' : '♻️ Esp. Infinito: OFF';
        btnTrainingAutoSpecEl.classList.toggle('is-active', trainingStats.autoFillSpecial);
        if (trainingStats.autoFillSpecial && P.special < 100) {
          P.special = 100;
        }
      };
      const onToggleMovesPanel = () => {
        if (!isTrainingMode || !arenaTrainingMovesPanelEl) return;
        const show = arenaTrainingMovesPanelEl.style.display === 'none';
        arenaTrainingMovesPanelEl.style.display = show ? 'block' : 'none';
      };

      if (arenaTrainingBarEl) {
        if (isTrainingMode) {
          arenaTrainingBarEl.style.display = 'flex';
          if (btnTrainingAutoSpecEl) {
            btnTrainingAutoSpecEl.textContent = '♻️ Esp. Infinito: ON';
            btnTrainingAutoSpecEl.classList.add('is-active');
          }
          renderTrainingMovesList();
          btnTrainingFillSpecialEl?.addEventListener('click', onFillSpecialClick);
          btnTrainingAutoSpecEl?.addEventListener('click', onToggleAutoSpec);
          btnTrainingMovesToggleEl?.addEventListener('click', onToggleMovesPanel);
        } else {
          arenaTrainingBarEl.style.display = 'none';
        }
      }
      if (arenaTrainingMovesPanelEl) arenaTrainingMovesPanelEl.style.display = 'none';

      const cleanupFightListeners = () => {
        window.removeEventListener('resize', syncCanvasResolution);
        window.removeEventListener('orientationchange', syncCanvasResolution);
        btnTrainingFillSpecialEl?.removeEventListener('click', onFillSpecialClick);
        btnTrainingAutoSpecEl?.removeEventListener('click', onToggleAutoSpec);
        btnTrainingMovesToggleEl?.removeEventListener('click', onToggleMovesPanel);
      };
      const specialTrayButtons = [];

      const syncSelectedSpecialLabel = () => {
        const chosen = P.specials[P.selectedSpecialIdx] || P.specials[0];
        if (btnSpecialTouchEl) {
          const smallEl = btnSpecialTouchEl.querySelector('small');
          if (smallEl) {
            smallEl.textContent = chosen?.nome_curto ? String(chosen.nome_curto).slice(0, 10) : '[Esp]';
          }
        }
        specialTrayButtons.forEach((btn, idx) => {
          btn.classList.toggle('is-selected', idx === P.selectedSpecialIdx);
        });
      };

      if (arenaSpecialTrayEl) {
        arenaSpecialTrayEl.textContent = '';
        if (P.specials.length > 1) {
          arenaSpecialTrayEl.style.display = 'flex';
          P.specials.forEach((sp, idx) => {
            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = 'special-combo-pill';
            const shortTag = sp.nome_curto || sp.nome || `Esp ${idx + 1}`;
            const hitCountLabel = Array.isArray(sp.hits) && sp.hits.length > 1 ? ` (${sp.hits.length}x)` : '';
            pill.textContent = `[${idx + 1}] ${shortTag}${hitCountLabel}`;
            pill.title = `${sp.nome || 'Especial'}${sp.sequencia_label ? ` — ${sp.sequencia_label}` : ''}`;
            pill.addEventListener('pointerdown', (ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              Sound8Bit.init();
              if (fightInstance) fightInstance.selectSpecial(idx, true);
            });
            arenaSpecialTrayEl.appendChild(pill);
            specialTrayButtons.push(pill);
          });
        } else {
          arenaSpecialTrayEl.style.display = 'none';
        }
      }
      syncSelectedSpecialLabel();
      const ai = activeMatch.ai_profile;
      const isTowerMode = Boolean(activeMatch.is_tower);
      const towerFloor = Number(activeMatch.tower_floor || 1);
      const towerTierLabel = String(activeMatch.tower_tier_label || activeMatch.opponent?.tower_tier_label || '').trim();
      const roundsToWin = Number(activeMatch.roundsToWin || (isTowerMode ? 1 : 2));
      const stageId = activeMatch.ringue_equipado || activeMatch.player?.ringue_equipado || 'tatame';
      const enemyPalette = resolveOpponentCornerPalette(activeMatch.player, activeMatch.opponent);

      const MIN_BODY_DIST = 54;
      const particles = [];
      const floatTexts = [];
      const strikeTrails = [];
      const telemetry = {
        parries: 0, checks: 0, combos: 0, counters: 0, dodges: 0,
        perfect_rounds: 0, socos: 0, chutes: 0, joelhos: 0, clinch: 0,
        criticos: 0, especiais_usados: 0, dano_causado: 0, startAtMs: Date.now()
      };

      let roundNum = 1;
      let roundTimer = 60;
      let statePhase = 'intro'; // intro | fight | round_over | match_over
      let phaseTimer = isTrainingMode ? 0.75 : 1.2;
      let bannerText = isTrainingMode
        ? 'ACADEMIA — TREINO LIVRE!'
        : (isTowerMode
          ? (towerTierLabel ? `TORRE ${towerFloor}/5 — ${towerTierLabel.toUpperCase()}!` : `TORRE ANDAR ${towerFloor}/5 — LUTE!`)
          : 'ROUND 1 — LUTE!');
      let subBannerText = isTrainingMode
        ? 'Pratique golpes, combos e especiais no saco de pancadas!'
        : (isTowerMode && roundsToWin >= 2 ? 'Melhor de 3 rounds!' : '');
      let aiDecisionCooldown = 0.25;
      let hitstopTimer = 0;
      let shakeTime = 0;
      let shakeIntensity = 0;
      let koSlowMoTimer = 0;
      let crowdFlashTimer = 0;
      let ropeBounce = 0;
      const clinchState = { active: false, timer: 0, playerTaps: 0, initiator: null };

      const triggerShake = (intensity = 5, duration = 0.16) => {
        shakeIntensity = Math.max(shakeIntensity, intensity);
        shakeTime = Math.max(shakeTime, duration);
        if (P.x < 160 || P.x > 800 || E.x < 160 || E.x > 800 || intensity >= 6) {
          ropeBounce = (Math.random() > 0.5 ? 1 : -1) * Math.min(5, Math.max(2, Math.round(intensity * 0.55)));
        }
      };
      const spawnStrikeTrail = (actor, kind, color) => {
        strikeTrails.push({
          x: actor.x + actor.dir * 32,
          y: actor.y - (kind === 'kick' ? 68 : (kind === 'teep' ? 78 : (kind === 'high_kick' ? 114 : 112))),
          dir: actor.dir,
          kind,
          color: color || (kind === 'special' ? '#ffe34d' : '#f8fafc'),
          life: 0.18,
          maxLife: 0.18
        });
      };
      const addFloat = (x, y, text, color = '#ffe34d') => {
        floatTexts.push({ x, y, text, color, life: 0.85 });
      };
      const addSparks = (x, y, color, count = 8) => {
        for (let i = 0; i < count; i++) {
          particles.push({
            x, y,
            vx: (Math.random() - 0.5) * 260,
            vy: (Math.random() - 0.8) * 220,
            color,
            life: 0.35 + Math.random() * 0.2
          });
        }
      };

      const isHoldingBackDir = (actor) => {
        if (actor === P) {
          const analogX = arenaAnalog.active ? arenaAnalog.x : 0;
          const moveX = (inputState.right ? 1 : 0) - (inputState.left ? 1 : 0) + (Math.abs(analogX) > 0.28 ? analogX : 0);
          return (actor.dir === 1 && moveX < -0.25) || (actor.dir === -1 && moveX > 0.25);
        }
        return false;
      };

      const isHoldingForwardDir = (actor) => {
        if (actor === P) {
          const analogX = arenaAnalog.active ? arenaAnalog.x : 0;
          const moveX = (inputState.right ? 1 : 0) - (inputState.left ? 1 : 0) + (Math.abs(analogX) > 0.28 ? analogX : 0);
          return (actor.dir === 1 && moveX > 0.25) || (actor.dir === -1 && moveX < -0.25);
        }
        return false;
      };

      const resolveContextualAttack = (actor, requestedType, opponent, holdingBack = false, holdingForward = false) => {
        const dist = Math.abs(actor.x - opponent.x);
        if (requestedType === 'jab') {
          if (dist <= 68 && actor.comboStep === 0) return 'elbow';
          if (actor.comboStep === 1 && actor.comboWindowTimer > 0) return 'cross';
          return 'jab';
        }
        if (requestedType === 'kick') {
          if (holdingBack) return 'teep';
          if (holdingForward) return 'high_kick';
          return 'kick';
        }
        return requestedType;
      };

      const startClinch = (initiator, target) => {
        if (initiator === P) telemetry.clinch++;
        clinchState.active = true;
        clinchState.timer = 0.80;
        clinchState.playerTaps = 0;
        clinchState.initiator = initiator;
        initiator.pose = 'clinch';
        target.pose = 'clinch';
        initiator.attackType = null;
        target.attackType = null;
        const mid = (initiator.x + target.x) / 2;
        initiator.x = Math.max(70, Math.min(890, mid - initiator.dir * 22));
        target.x = Math.max(70, Math.min(890, mid + initiator.dir * 22));
        Sound8Bit.sfx('block');
        addFloat(mid, WORLD_FLOOR_Y - 140, 'CLINCH!', '#f97316');
      };

      const triggerDash = (actor, moveDir) => {
        if (statePhase !== 'fight') return false;
        if (!moveDir || actor.stunTimer > 0 || actor.hurtTimer > 0 || actor.attackType || actor.y < WORLD_FLOOR_Y) return false;
        if (actor.dashCooldown > 0 || actor.stamina < 10) return false;
        actor.stamina = Math.max(0, actor.stamina - 10);
        actor.dashTimer = 0.16;
        actor.dashCooldown = 0.45;
        actor.vx = Math.sign(moveDir) * 520 * actor.profile.combat_stats.moveSpeedMult;
        if (Math.sign(moveDir) === -actor.dir) {
          actor.dashInvulnTimer = 0.12;
        }
        Sound8Bit.sfx('dash');
        addSparks(actor.x - Math.sign(moveDir) * 14, actor.y - 16, '#38bdf8', 4);
        return true;
      };

      const startSpecialComboStep = (actor, hitPose, specialMove, isFirst, isFinal) => {
        const fatigueMult = actor.isExhausted ? 1.22 : 1.0;
        const scale = actor.profile.combat_stats.cooldownScale * fatigueMult;
        const windupFactor = isFirst ? Number(specialMove?.windupFactor || 0.85) : 0.35;
        const stepDef = ATTACK_DEFS[hitPose] || ATTACK_DEFS.special;
        actor.attackType = 'special';
        actor.attackHitDone = false;
        actor.attackPhase = 'windup';
        actor.attackElapsed = 0;
        actor.attackWindup = Math.max(0.045, (stepDef.windup || 0.14) * scale * windupFactor);
        actor.attackActive = Math.max(0.06, (isFinal ? 0.14 : 0.085) * scale);
        actor.attackDuration = actor.attackWindup + actor.attackActive + (isFinal ? 0.24 : 0.05) * scale;
        actor.pose = hitPose === 'special' ? 'special' : hitPose;
        actor.poseTimer = actor.attackDuration;
        actor.cooldown = isFinal ? (actor.attackDuration + 0.06 * scale) : 0;
        if (hitPose === 'flying_knee') {
          actor.vy = -260;
          actor.vx = actor.dir * 320;
        } else if (hitPose === 'spinning_elbow' || hitPose === 'cross' || hitPose === 'high_kick' || hitPose === 'special') {
          actor.vx = actor.dir * (isFirst ? 290 : 210);
        } else {
          actor.vx = actor.dir * (isFirst ? 240 : 175);
        }
      };

      const launchAttack = (actor, requestedType, opts = {}) => {
        if (statePhase !== 'fight') return false;
        if (clinchState.active) {
          if (actor === P && requestedType !== 'special') {
            clinchState.playerTaps++;
            Sound8Bit.sfx('swing');
            addSparks((P.x + E.x) / 2, WORLD_FLOOR_Y - 85, '#f97316', 3);
          }
          return false;
        }
        if (actor.stunTimer > 0 || actor.hurtTimer > 0 || actor.cooldown > 0 || actor.attackType) return false;

        const opponent = actor === P ? E : P;
        const dist = Math.abs(actor.x - opponent.x);
        if (!isTrainingMode && requestedType === 'knee' && dist <= 62 && opponent.y >= WORLD_FLOOR_Y && opponent.stunTimer <= 0 && !opponent.attackType && actor.stamina >= 18) {
          actor.stamina -= 18;
          startClinch(actor, opponent);
          return true;
        }

        const holdingBack = opts.holdingBack !== undefined ? opts.holdingBack : isHoldingBackDir(actor);
        const holdingForward = opts.holdingForward !== undefined ? opts.holdingForward : isHoldingForwardDir(actor);
        const type = resolveContextualAttack(actor, requestedType, opponent, holdingBack, holdingForward);
        const def = ATTACK_DEFS[type];
        if (!def) return false;

        let chosenSpecial = null;
        if (type === 'special') {
          if (actor.special < 100) return false;
          const specialsPool = Array.isArray(actor.specials) && actor.specials.length > 0
            ? actor.specials
            : [actor.profile?.especial_assinatura || { id: 'tiger_strike', nome: 'Golpe do Tigre', cor: '#ffe34d' }];
          const chosenIdx = opts.specialIndex !== undefined
            ? Math.max(0, Math.min(specialsPool.length - 1, Number(opts.specialIndex) || 0))
            : (actor === E && specialsPool.length > 1
              ? Math.floor(Math.random() * specialsPool.length)
              : Math.max(0, Math.min(specialsPool.length - 1, actor.selectedSpecialIdx || 0)));
          chosenSpecial = specialsPool[chosenIdx] || specialsPool[0];
          actor.special = 0;
          actor.activeSpecialMove = chosenSpecial;
          if (actor === P) telemetry.especiais_usados++;
          Sound8Bit.sfx('special');
          haptic([35, 25, 55]);
        } else {
          if (actor.stamina < def.cost) return false;
          actor.stamina -= def.cost;
          if (actor === P) {
            if (type === 'jab' || type === 'cross' || type === 'elbow') telemetry.socos++;
            else if (type === 'kick' || type === 'high_kick' || type === 'teep') telemetry.chutes++;
            else if (type === 'knee') telemetry.joelhos++;
          }
          Sound8Bit.sfx('swing');
        }

        const inComboChain = actor.comboWindowTimer > 0 && actor.comboStep > 0 && actor.comboStep < 3 && type !== 'special' && type !== 'teep';
        const nextStep = inComboChain ? actor.comboStep + 1 : 1;
        actor.comboStep = nextStep;
        actor.comboBonus = inComboChain ? 0.15 : 0;
        actor.comboWindowTimer = 0;

        if (type === 'special' && Array.isArray(chosenSpecial?.hits) && chosenSpecial.hits.length > 1) {
          actor.specialComboTotalHits = chosenSpecial.hits.length;
          actor.specialComboHitIndex = 0;
          actor.specialComboQueue = chosenSpecial.hits.slice(1);
          addFloat(actor.x, actor.y - 158, `${String(chosenSpecial.nome || 'COMBO ESPECIAL').toUpperCase()}!`, chosenSpecial.cor || '#ffe34d');
          startSpecialComboStep(actor, chosenSpecial.hits[0], chosenSpecial, true, false);
          return true;
        }

        const specialId = chosenSpecial?.id || actor.profile?.especial_assinatura?.id || 'tiger_strike';
        const fatigueMult = actor.isExhausted ? 1.22 : 1.0;
        const scale = actor.profile.combat_stats.cooldownScale * fatigueMult;
        const comboSpeed = inComboChain ? 0.82 : 1.0;
        const specialWindupFactor = (type === 'special' && specialId === 'blitz_combo') ? 0.65 : 1.0;

        actor.specialComboQueue = [];
        actor.specialComboTotalHits = 1;
        actor.specialComboHitIndex = 0;
        actor.attackType = type;
        actor.attackHitDone = false;
        actor.attackPhase = 'windup';
        actor.attackElapsed = 0;
        actor.attackWindup = def.windup * scale * comboSpeed * specialWindupFactor;
        actor.attackActive = def.active * scale;
        actor.attackDuration = actor.attackWindup + actor.attackActive + (def.recovery * scale);

        if (type === 'special') {
          actor.pose = specialId === 'flying_knee'
            ? 'flying_knee'
            : (specialId === 'spinning_elbow' ? 'spinning_elbow' : 'special');
          if (specialId === 'flying_knee') {
            actor.vy = -340;
            actor.vx += actor.dir * 380;
            addFloat(actor.x, actor.y - 155, 'JOELHADA VOADORA!', '#ef4444');
          } else if (specialId === 'blitz_combo') {
            actor.vx += actor.dir * 360;
            addFloat(actor.x, actor.y - 155, 'SEQUÊNCIA RELÂMPAGO!', '#22c55e');
          } else if (specialId === 'spinning_elbow') {
            actor.vx += actor.dir * 260;
            addFloat(actor.x, actor.y - 155, 'COTOVELADA GIRATÓRIA!', '#a855f7');
          } else if (specialId === 'clinch_sweep') {
            actor.vx += actor.dir * 290;
            addFloat(actor.x, actor.y - 155, 'CLINCH + QUEDA!', '#f97316');
          } else {
            actor.vx += actor.dir * 320;
            addFloat(actor.x, actor.y - 155, 'GOLPE DO TIGRE!', '#ffe34d');
          }
        } else {
          actor.activeSpecialMove = null;
          actor.pose = type;
          if (type === 'cross' || type === 'knee') actor.vx += actor.dir * 120;
        }

        actor.poseTimer = actor.attackDuration;
        actor.cooldown = actor.attackDuration + (inComboChain ? 0.02 * scale : 0.055 * scale);
        if (inComboChain) {
          if (actor === P) telemetry.combos++;
          addFloat(actor.x, actor.y - 148, `COMBO x${nextStep}!`, '#38bdf8');
        }
        return true;
      };

      fightInstance = {
        triggerPlayerAction(act) {
          if (act === 'jump') {
            if (statePhase === 'fight' && P.y >= WORLD_FLOOR_Y && !P.attackType && P.stunTimer <= 0 && P.stamina >= 8) {
              P.vy = -560;
              P.stamina -= 8;
            }
            return;
          }
          launchAttack(P, act);
        },
        selectSpecial(idx, triggerIfReady = false) {
          if (!Array.isArray(P.specials) || P.specials.length === 0) return;
          if (idx < 0 || idx >= P.specials.length) return;
          P.selectedSpecialIdx = idx;
          syncSelectedSpecialLabel();
          if (triggerIfReady && statePhase === 'fight' && P.special >= 100) {
            launchAttack(P, 'special', { specialIndex: idx });
          }
        },
        triggerDash(moveDir) {
          triggerDash(P, moveDir);
        },
        destroy() {
          cleanupFightListeners();
          clearSpecialTrayUi();
          if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
        }
      };

      const resolveHit = (attacker, defender) => {
        const atkType = attacker.attackType;
        const def = ATTACK_DEFS[atkType];
        if (!def) return;
        const dist = Math.abs(attacker.x - defender.x);
        if (dist > def.range) return;
        if (def.hitY === 'low' && defender.y < 395) return; // Salto esquiva chute baixo!

        // Esquiva rápida (footwork step back)
        if (defender.dashInvulnTimer > 0) {
          if (defender === P) telemetry.dodges++;
          addFloat(defender.x, defender.y - 130, 'ESQUIVA!', '#38bdf8');
          addSparks(defender.x, defender.y - 70, '#38bdf8', 5);
          return;
        }

        const atkStats = attacker.profile.combat_stats;
        const defStats = defender.profile.combat_stats;
        const activeSpecial = atkType === 'special' ? attacker.activeSpecialMove : null;
        const specialId = atkType === 'special' ? (activeSpecial?.id || attacker.profile?.especial_assinatura?.id || 'tiger_strike') : null;
        const totalComboHits = Math.max(1, Number(attacker.specialComboTotalHits || 1));
        const isMultiHitSpecial = atkType === 'special' && totalComboHits > 1;
        const isFinalSpecialHit = !isMultiHitSpecial || Number(attacker.specialComboHitIndex || 0) >= (totalComboHits - 1);

        let dmg;
        if (isMultiHitSpecial) {
          const totalSpecialDmg = def.dmg * (activeSpecial?.totalDmgMult || 1.15) * atkStats.damageMult * (1 + (attacker.comboBonus || 0));
          const weightSum = (totalComboHits - 1) + 1.35;
          const stepWeight = isFinalSpecialHit ? 1.35 : 1.0;
          dmg = totalSpecialDmg * (stepWeight / weightSum);
        } else {
          dmg = def.dmg * atkStats.damageMult * (1 + (attacker.comboBonus || 0));
          if (specialId === 'flying_knee') dmg *= 1.08;
        }
        const extraCrit = atkType === 'special'
          ? (specialId === 'spinning_elbow' ? 0.15 : Number(activeSpecial?.extraCrit || 0))
          : 0;
        const isCrit = Math.random() < (atkStats.critChance + extraCrit);
        if (isCrit) {
          dmg *= 1.25;
          if (attacker === P) telemetry.criticos++;
        }
        if (attacker.parryCounterUntil > performance.now()) {
          dmg *= (1 + atkStats.counterBonus);
          attacker.parryCounterUntil = 0;
          addFloat(defender.x, defender.y - 150, 'CONTRA-ATAQUE!', '#38bdf8');
        }

        // Counter Hit: interrompe preparação (windup) do adversário
        const isCounterHit = Boolean(defender.attackType && defender.attackPhase === 'windup');
        if (isCounterHit) {
          dmg *= 1.25;
          if (attacker === P) telemetry.counters++;
          defender.attackType = null;
          defender.attackPhase = null;
          defender.poseTimer = 0;
        }

        const isDefenderGuarding = defender.pose === 'guard' && defender.y >= WORLD_FLOOR_Y && defender.guardBrokenTimer <= 0;
        const nowMs = performance.now();
        const parryWindow = defStats.parryWindowMs;

        if (isDefenderGuarding && (nowMs - defender.guardStartMs) <= parryWindow) {
          Sound8Bit.sfx('parry');
          Sound8Bit.sfx('crowd');
          haptic([25, 30, 45]);
          crowdFlashTimer = 0.55;
          hitstopTimer = 0.07;
          triggerShake(6, 0.16);
          defender.stamina = Math.min(defender.maxStamina, defender.stamina + 22);
          defender.parryCounterUntil = nowMs + 1400;
          defender.special = Math.min(100, defender.special + 18 * defStats.specialChargeMult);
          attacker.stunTimer = 0.55;
          attacker.pose = 'idle';
          attacker.attackType = null;
          attacker.attackPhase = null;
          if (defender === P) telemetry.parries++;
          else {
            defender.aiGuardHoldTimer = 0;
            aiDecisionCooldown = 0.04;
          }
          addSparks(defender.x, defender.y - 80, '#38bdf8', 12);
          addFloat(defender.x, defender.y - 135, 'PARRY PERFEITO!', '#38bdf8');
          return;
        }

        // Check de Canela contra chutes baixos
        if (isDefenderGuarding && def.hitY === 'low' && (((nowMs - defender.guardStartMs) <= parryWindow * 1.45) || (!defender.isExhausted && defender.stamina >= 35))) {
          Sound8Bit.sfx('check');
          Sound8Bit.sfx('crowd');
          haptic([25, 30, 45]);
          crowdFlashTimer = 0.4;
          hitstopTimer = 0.065;
          triggerShake(5, 0.15);
          defender.checkTimer = 0.28;
          defender.pose = 'check';
          defender.stamina = Math.max(0, defender.stamina - 6);
          defender.parryCounterUntil = nowMs + 1200;
          const recoilDmg = Math.max(3, Math.round(3 + (defStats.damageMult - 1) * 8));
          attacker.hp = Math.max(1, attacker.hp - recoilDmg);
          attacker.stunTimer = 0.38;
          attacker.vx = -attacker.dir * 190;
          attacker.attackType = null;
          attacker.attackPhase = null;
          if (defender === P) {
            telemetry.checks++;
            telemetry.dano_causado += recoilDmg;
          } else {
            defender.aiGuardHoldTimer = 0;
            aiDecisionCooldown = 0.04;
          }
          addSparks((attacker.x + defender.x) / 2, defender.y - 45, '#fde047', 10);
          addFloat(defender.x, defender.y - 130, 'CHECK DE CANELA!', '#fde047');
          return;
        }

        if (isDefenderGuarding) {
          const exhaustChip = defender.isExhausted ? 0.45 : 0.25;
          const chip = Math.max(2, Math.round(dmg * exhaustChip * atkStats.guardBreakMult));
          defender.hp = Math.max(0, defender.hp - chip);
          const guardBreakBonus = specialId === 'flying_knee'
            ? 1.35
            : (isMultiHitSpecial ? Number(activeSpecial?.guardBreakBonus || 1.2) / totalComboHits : 1.0);
          const baseGuardDrain = isMultiHitSpecial ? (def.guardDmg / totalComboHits) * (isFinalSpecialHit ? 1.4 : 0.9) : def.guardDmg;
          const guardDrain = baseGuardDrain * atkStats.guardBreakMult * guardBreakBonus * (defender.isExhausted ? 1.4 : 1.0);
          defender.stamina = Math.max(0, defender.stamina - guardDrain);
          defender.vx = attacker.dir * (def.knockback * (isMultiHitSpecial && !isFinalSpecialHit ? 0.18 : 0.45));
          if (attacker === P) telemetry.dano_causado += chip;

          if (defender.stamina <= 0) {
            defender.isExhausted = true;
            defender.stunTimer = 0.85;
            defender.guardBrokenTimer = 0.85;
            defender.pose = 'guard_break';
            defender.wasGuarding = false;
            hitstopTimer = 0.085;
            triggerShake(9, 0.22);
            crowdFlashTimer = 0.5;
            Sound8Bit.sfx('guard_break');
            Sound8Bit.sfx('crowd');
            haptic([35, 25, 55]);
            addSparks(defender.x, defender.y - 80, '#f97316', 14);
            addFloat(defender.x, defender.y - 140, 'GUARDA QUEBRADA!', '#f97316');
          } else {
            hitstopTimer = 0.028;
            triggerShake(2.5, 0.09);
            Sound8Bit.sfx('block');
            haptic(12);
            addSparks((attacker.x + defender.x) / 2, defender.y - 80, '#94a3b8', 5);
            addFloat(defender.x, defender.y - 120, `BLOQ -${chip}`, '#cbd5e1');
          }
          return;
        }

        const finalDmg = Math.max(1, Math.round(dmg));
        if (isTrainingMode && defender === E) {
          E.hp = E.maxHp;
          const kickImpulse = (def.knockback || 180) / 145;
          const stepFactor = (isMultiHitSpecial && !isFinalSpecialHit) ? 0.45 : 1.0;
          bagState.angularVel = Math.max(-4.5, Math.min(4.5, bagState.angularVel + attacker.dir * kickImpulse * stepFactor * 1.45));
          bagState.squish = 1.0;
          bagState.flashTimer = 0.10;
          trainingStats.currentHits++;
          if (trainingStats.currentHits > trainingStats.maxHits) trainingStats.maxHits = trainingStats.currentHits;
          trainingStats.comboDamage += finalDmg;
          trainingStats.totalDamage += finalDmg;
          trainingStats.hitResetTimer = 1.8;
          trainingStats.lastMove = atkType === 'special'
            ? String(activeSpecial?.nome || def.label || 'ESPECIAL')
            : def.label;
          if (atkType !== 'special') {
            attacker.special = Math.min(100, attacker.special + 18 * atkStats.specialChargeMult);
          }
          hitstopTimer = Math.max(hitstopTimer, (def.hitstop || 0.045) * (isMultiHitSpecial && !isFinalSpecialHit ? 0.55 : 1.0));
          triggerShake((def.shake || 5) * (isMultiHitSpecial && !isFinalSpecialHit ? 0.5 : 0.9), 0.14);
          haptic(atkType === 'special' ? [35, 25, 55] : (['kick', 'high_kick', 'knee', 'teep'].includes(atkType) ? 35 : 15));
          Sound8Bit.sfx(isCrit ? 'crit' : (ATTACK_DEFS[atkType] ? (atkType === 'high_kick' ? 'kick' : atkType) : 'hit'));
          if (atkType === 'special') {
            Sound8Bit.sfx('crowd');
            crowdFlashTimer = 0.35;
          }
          addSparks(bagState.x - 16, bagState.pivotY + 150, isCrit || atkType === 'special' ? '#ffe34d' : '#f97316', isCrit ? 12 : 8);
          addFloat(bagState.x - 10, bagState.pivotY + 95, `${trainingStats.currentHits} HIT! -${finalDmg}`, isCrit || atkType === 'special' ? '#ffe34d' : '#fca5a5');
          return;
        }

        defender.hp = Math.max(0, defender.hp - finalDmg);
        defender.hurtTimer = isCounterHit ? 0.30 : 0.18;
        defender.pose = 'hit';
        const kbFactor = (isMultiHitSpecial && !isFinalSpecialHit) ? 0.24 : 1.0;
        defender.vx = attacker.dir * (def.knockback || 180) * kbFactor * (isCounterHit ? 1.2 : 1.0);
        if (specialId === 'clinch_sweep' || (isMultiHitSpecial && isFinalSpecialHit && Number(activeSpecial?.stunFinal || 0) > 0)) {
          defender.stunTimer = Math.max(defender.stunTimer, Number(activeSpecial?.stunFinal || 0.75));
          defender.pose = 'guard_break';
          addFloat(defender.x, defender.y - 160, 'SWEEP!', '#f97316');
        }
        if (atkType !== 'special') {
          attacker.special = Math.min(100, attacker.special + 14 * atkStats.specialChargeMult);
        }
        defender.special = Math.min(100, defender.special + 8 * defStats.specialChargeMult);
        if (attacker === P) telemetry.dano_causado += finalDmg;

        hitstopTimer = Math.max(hitstopTimer, (def.hitstop || 0.05) + (isCounterHit || isCrit ? 0.025 : 0));
        triggerShake((def.shake || 5) + (isCrit || isCounterHit ? 3 : 0), 0.18);
        haptic(atkType === 'special' || isCounterHit ? [35, 25, 55] : (['kick', 'high_kick', 'knee', 'teep'].includes(atkType) ? 35 : 15));

        if (isCounterHit) {
          Sound8Bit.sfx('counter');
          addFloat(defender.x, defender.y - 150, 'COUNTER HIT!', '#fde047');
        } else {
          Sound8Bit.sfx(isCrit ? 'crit' : (ATTACK_DEFS[atkType] ? (atkType === 'high_kick' ? 'kick' : atkType) : 'hit'));
        }
        if (atkType === 'special') {
          Sound8Bit.sfx('crowd');
          crowdFlashTimer = 0.6;
        }
        addSparks(defender.x, defender.y - 85, isCrit || isCounterHit ? '#ffe34d' : '#ef4444', isCrit ? 14 : 9);
        addFloat(defender.x, defender.y - 125, `${isCrit ? 'CRIT ' : ''}-${finalDmg}`, isCrit || isCounterHit ? '#ffe34d' : '#fca5a5');
      };

      const resetRoundPositions = () => {
        resetArenaControls();
        strikeTrails.length = 0;
        hitstopTimer = 0;
        shakeTime = 0;
        shakeIntensity = 0;
        koSlowMoTimer = 0;
        crowdFlashTimer = 0;
        clinchState.active = false;
        [P, E].forEach((a, idx) => {
          a.x = idx === 0 ? 250 : 710;
          a.y = WORLD_FLOOR_Y;
          a.vx = 0;
          a.vy = 0;
          a.hp = a.maxHp;
          a.stamina = a.maxStamina;
          a.activeSpecialMove = null;
          a.specialComboQueue = [];
          a.specialComboTotalHits = 1;
          a.specialComboHitIndex = 0;
          a.pose = 'idle';
          a.attackType = null;
          a.attackPhase = null;
          a.comboStep = 0;
          a.comboWindowTimer = 0;
          a.isExhausted = false;
          a.checkTimer = 0;
          a.dashTimer = 0;
          a.dashCooldown = 0;
          a.dashInvulnTimer = 0;
          a.guardBrokenTimer = 0;
          a.stunTimer = 0;
          a.hurtTimer = 0;
          a.telegraphTimer = 0;
          a.queuedAiAction = null;
          a.aiGuardHoldTimer = 0;
          a.aiGuardEvaluatedAtk = null;
          a.enraged = false;
        });
        roundTimer = 60;
        statePhase = 'intro';
        phaseTimer = 1.25;
        bannerText = `ROUND ${roundNum} — LUTE!`;
        subBannerText = '';
        Sound8Bit.sfx('bell');
      };

      const endMatch = () => {
        Sound8Bit.stopSarama();
        cleanupFightListeners();
        resetArenaControls();
        statePhase = 'match_over';
        if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
        fightInstance = null;
        const durSec = Math.max(4, Math.min(590, Math.round((Date.now() - telemetry.startAtMs) / 1000)));
        const venceu = P.roundsWon >= roundsToWin;
        if (typeof onMatchComplete === 'function') {
          onMatchComplete({
            match_token: activeMatch.match_token,
            rounds_vencidos: P.roundsWon,
            rounds_perdidos: E.roundsWon,
            duracao_segundos: durSec,
            venceu,
            remaining_hp_ratio: Math.max(0, P.hp / P.maxHp),
            telemetry
          });
        }
      };

      let lastTime = performance.now();
      const tick = (now) => {
        const rawDt = Math.min(0.05, (now - lastTime) / 1000);
        lastTime = now;

        if (shakeTime > 0) {
          shakeTime = Math.max(0, shakeTime - rawDt);
          if (shakeTime <= 0) shakeIntensity = 0;
        }
        if (crowdFlashTimer > 0) {
          crowdFlashTimer = Math.max(0, crowdFlashTimer - rawDt);
        }
        if (Math.abs(ropeBounce) > 0.1) {
          ropeBounce *= Math.max(0, 1 - rawDt * 12);
        } else {
          ropeBounce = 0;
        }

        let dt = rawDt;
        if (koSlowMoTimer > 0) {
          koSlowMoTimer = Math.max(0, koSlowMoTimer - rawDt);
          dt = rawDt * 0.28;
        }

        if (hitstopTimer > 0) {
          hitstopTimer = Math.max(0, hitstopTimer - rawDt);
          dt = 0;
        }

        // Atualiza fase
        if (statePhase === 'intro') {
          phaseTimer -= rawDt;
          if (phaseTimer <= 0) statePhase = 'fight';
        } else if (statePhase === 'round_over') {
          phaseTimer -= dt;
          if (phaseTimer <= 0) {
            if (P.roundsWon >= roundsToWin || E.roundsWon >= roundsToWin) {
              endMatch();
              return;
            }
            roundNum++;
            resetRoundPositions();
          }
        } else if (statePhase === 'fight' && dt > 0) {
          if (isTrainingMode) {
            trainingStats.elapsedSec += dt;
            if (trainingStats.hitResetTimer > 0) {
              trainingStats.hitResetTimer = Math.max(0, trainingStats.hitResetTimer - dt);
              if (trainingStats.hitResetTimer <= 0) {
                trainingStats.currentHits = 0;
                trainingStats.comboDamage = 0;
              }
            }
            if (bagState.flashTimer > 0) bagState.flashTimer = Math.max(0, bagState.flashTimer - dt);
            if (bagState.squish > 0) bagState.squish = Math.max(0, bagState.squish - dt * 5.5);
            const angularAcc = (-26 * bagState.angle) - (4.2 * bagState.angularVel);
            bagState.angularVel += angularAcc * dt;
            bagState.angle = Math.max(-0.62, Math.min(0.62, bagState.angle + bagState.angularVel * dt));

            if (trainingStats.autoFillSpecial && P.special < 100 && !P.attackType && P.specialComboQueue.length === 0) {
              trainingStats.autoFillTimer += dt;
              if (trainingStats.autoFillTimer >= 1.1) {
                P.special = 100;
                trainingStats.autoFillTimer = 0;
              }
            } else {
              trainingStats.autoFillTimer = 0;
            }
            P.hp = P.maxHp;
            E.hp = E.maxHp;
          } else {
            roundTimer = Math.max(0, roundTimer - dt);
          }

          // Atualiza face direction
          if (isTrainingMode) {
            P.dir = 1;
            E.dir = -1;
          } else if (P.x < E.x) { P.dir = 1; E.dir = -1; }
          else { P.dir = -1; E.dir = 1; }

          // Mini-Clinch na curta distância
          if (clinchState.active) {
            clinchState.timer -= dt;
            P.pose = 'clinch';
            E.pose = 'clinch';
            if (clinchState.timer <= 0) {
              clinchState.active = false;
              const pScore = (P.profile.pilares.forca + P.profile.pilares.agilidade) + clinchState.playerTaps * 2.4;
              const eScore = (E.profile.pilares.forca + E.profile.pilares.agilidade) + Math.random() * 6;
              const winner = pScore >= eScore ? P : E;
              const loser = winner === P ? E : P;
              const clinchDmg = Math.max(12, Math.round(14 * winner.profile.combat_stats.damageMult));
              loser.hp = Math.max(0, loser.hp - clinchDmg);
              loser.stunTimer = 0.72;
              loser.pose = 'guard_break';
              loser.vx = winner.dir * 320;
              winner.pose = 'knee';
              winner.poseTimer = 0.22;
              winner.special = Math.min(100, winner.special + 16);
              if (winner === P) telemetry.dano_causado += clinchDmg;
              hitstopTimer = 0.085;
              triggerShake(8, 0.20);
              crowdFlashTimer = 0.45;
              Sound8Bit.sfx('knee');
              Sound8Bit.sfx('crowd');
              haptic([35, 25, 55]);
              addSparks(loser.x, loser.y - 80, '#f97316', 12);
              addFloat(loser.x, loser.y - 140, `SWEEP! -${clinchDmg}`, '#f97316');
            }
          }

          // Regeneração, Fadiga realista, Física de empurrão & Ataque em 3 fases
          [P, E].forEach(a => {
            if (a.cooldown > 0) a.cooldown = Math.max(0, a.cooldown - dt);
            if (a.stunTimer > 0) a.stunTimer = Math.max(0, a.stunTimer - dt);
            if (a.hurtTimer > 0) a.hurtTimer = Math.max(0, a.hurtTimer - dt);
            if (a.checkTimer > 0) a.checkTimer = Math.max(0, a.checkTimer - dt);
            if (a.stunTimer > 0 || a.hurtTimer > 0 || a.guardBrokenTimer > 0) {
              a.specialComboQueue = [];
              a.activeSpecialMove = null;
            }
            if (a.dashTimer > 0) a.dashTimer = Math.max(0, a.dashTimer - dt);
            if (a.dashCooldown > 0) a.dashCooldown = Math.max(0, a.dashCooldown - dt);
            if (a.dashInvulnTimer > 0) a.dashInvulnTimer = Math.max(0, a.dashInvulnTimer - dt);
            if (a.guardBrokenTimer > 0) a.guardBrokenTimer = Math.max(0, a.guardBrokenTimer - dt);
            if (a.comboWindowTimer > 0) {
              a.comboWindowTimer = Math.max(0, a.comboWindowTimer - dt);
              if (a.comboWindowTimer <= 0) a.comboStep = 0;
            }

            if (a.pose !== 'guard' && !a.attackType) {
              const regenMult = isTrainingMode ? 2.5 : 1.0;
              a.stamina = Math.min(a.maxStamina, a.stamina + a.profile.combat_stats.staminaRegen * regenMult * dt);
            }
            if (isTrainingMode && a === P) {
              a.isExhausted = false;
            }

            // Fadiga realista (abaixo de 20% entra em Ofegante até recuperar 30%)
            if (!a.isExhausted && a.stamina < a.maxStamina * 0.20) {
              a.isExhausted = true;
            } else if (a.isExhausted && a.stamina >= a.maxStamina * 0.30) {
              a.isExhausted = false;
            }
            if (a.isExhausted) {
              a.sweatTimer -= dt;
              if (a.sweatTimer <= 0) {
                a.sweatTimer = 0.25;
                particles.push({ x: a.x + (Math.random() - 0.5) * 14, y: a.y - 115, vx: (Math.random() - 0.5) * 35, vy: -30, color: '#38bdf8', life: 0.32 });
              }
            }

            // Velocidade horizontal + desaceleração suave (knockback & dash)
            if (Math.abs(a.vx) > 2) {
              a.x = Math.max(60, Math.min(900, a.x + a.vx * dt));
              a.vx *= Math.exp(-10 * dt);
            } else {
              a.vx = 0;
            }

            if (a.y < WORLD_FLOOR_Y || a.vy !== 0) {
              a.vy += 1550 * dt;
              a.y += a.vy * dt;
              if (a.y >= WORLD_FLOOR_Y) { a.y = WORLD_FLOOR_Y; a.vy = 0; }
            }

            if (a.poseTimer > 0) {
              a.poseTimer -= dt;
              if (a.attackType) {
                a.attackElapsed += dt;
                if (a.attackElapsed < a.attackWindup) {
                  a.attackPhase = 'windup';
                } else if (a.attackElapsed < a.attackWindup + a.attackActive) {
                  if (a.attackPhase !== 'active') {
                    a.attackPhase = 'active';
                    spawnStrikeTrail(a, a.attackType, a === P ? '#7dd3fc' : '#fca5a5');
                  }
                  if (!a.attackHitDone) {
                    a.attackHitDone = true;
                    resolveHit(a, a === P ? E : P);
                  }
                } else {
                  a.attackPhase = 'recovery';
                }
              }
              if (a.poseTimer <= 0) {
                const foe = a === P ? E : P;
                if (a.attackType === 'special' && Array.isArray(a.specialComboQueue) && a.specialComboQueue.length > 0 && a.stunTimer <= 0 && a.hurtTimer <= 0 && foe.hp > 0) {
                  const nextPose = a.specialComboQueue.shift();
                  a.specialComboHitIndex = Number(a.specialComboHitIndex || 0) + 1;
                  const isFinalHit = a.specialComboQueue.length === 0;
                  Sound8Bit.sfx('swing');
                  startSpecialComboStep(a, nextPose, a.activeSpecialMove, false, isFinalHit);
                } else {
                  if (a.attackType && a.attackType !== 'special' && a.comboStep < 3) {
                    a.comboWindowTimer = 0.36;
                  } else {
                    a.comboStep = 0;
                  }
                  a.attackType = null;
                  a.attackPhase = null;
                  a.activeSpecialMove = null;
                  a.specialComboQueue = [];
                  a.specialComboTotalHits = 1;
                  a.specialComboHitIndex = 0;
                  a.pose = 'idle';
                }
              }
            } else if (a.guardBrokenTimer > 0) {
              a.pose = 'guard_break';
            } else if (a.checkTimer > 0) {
              a.pose = 'check';
            }
          });

          // Controles Jogador (Teclado + Analógico Virtual)
          if (!clinchState.active && P.stunTimer <= 0 && P.hurtTimer <= 0 && P.checkTimer <= 0 && P.guardBrokenTimer <= 0 && !P.attackType) {
            const wantGuard = inputState.guard || (arenaAnalog.active && arenaAnalog.y > 0.45);
            const analogAxisX = (arenaAnalog.active && Math.abs(arenaAnalog.x) > 0.20) ? arenaAnalog.x : 0;

            if (wantGuard && P.y >= WORLD_FLOOR_Y) {
              if (!P.wasGuarding) P.guardStartMs = now;
              P.wasGuarding = true;
              P.pose = 'guard';
            } else {
              P.wasGuarding = false;
              const speed = 250 * P.profile.combat_stats.moveSpeedMult * (P.isExhausted ? 0.88 : 1.0);
              if (inputState.left && !inputState.right) {
                P.x = Math.max(60, P.x - speed * dt);
                P.pose = 'walk';
              } else if (inputState.right && !inputState.left) {
                P.x = Math.min(900, P.x + speed * dt);
                P.pose = 'walk';
              } else if (analogAxisX !== 0) {
                const mag = Math.min(1, Math.max(0.45, Math.abs(analogAxisX)));
                P.x = Math.max(60, Math.min(900, P.x + Math.sign(analogAxisX) * speed * mag * dt));
                P.pose = 'walk';
              } else if (P.pose !== 'guard') {
                P.pose = 'idle';
              }
            }
          }

          // Botão Especial touch e bandeja de combos especiais
          const specBtn = btnSpecialTouchEl;
          const canSpec = P.special >= 100;
          if (specBtn) {
            specBtn.disabled = !canSpec;
            specBtn.classList.toggle('is-ready', canSpec);
          }
          specialTrayButtons.forEach((pill, idx) => {
            pill.classList.toggle('is-selected', idx === P.selectedSpecialIdx);
            pill.classList.toggle('is-ready', canSpec);
          });

          // IA do Lutador Fantasma (Tática: Esquiva, Defesa Real, Enrage e Combos de 3 Golpes) — desativada no modo Treino
          if (!isTrainingMode && ai.enrageEnabled && !E.enraged && (E.hp / E.maxHp) <= 0.42 && E.hp > 0) {
            E.enraged = true;
            E.special = Math.min(100, E.special + 40);
            E.profile.combat_stats.staminaRegen = Number((E.profile.combat_stats.staminaRegen * 1.18).toFixed(2));
            triggerShake(7, 0.22);
            crowdFlashTimer = 0.45;
            addSparks(E.x, E.y - 80, '#ef4444', 14);
            addFloat(E.x, E.y - 152, 'FÚRIA DO MESTRE!', '#ef4444');
          }

          if (E.aiGuardHoldTimer > 0) {
            E.aiGuardHoldTimer = Math.max(0, E.aiGuardHoldTimer - dt);
          }
          if (!P.attackType) {
            E.aiGuardEvaluatedAtk = null;
          }

          if (isTrainingMode) {
            E.x = bagState.x;
            E.y = WORLD_FLOOR_Y;
          } else if (!clinchState.active && E.telegraphTimer > 0) {
            E.telegraphTimer -= dt;
            if (E.telegraphTimer <= 0 && E.queuedAiAction) {
              const act = E.queuedAiAction;
              const holdBack = Boolean(E.queuedAiBack);
              const holdFwd = Boolean(E.queuedAiForward);
              E.queuedAiAction = null;
              E.queuedAiBack = false;
              E.queuedAiForward = false;
              launchAttack(E, act, { holdingBack: holdBack, holdingForward: holdFwd });
            }
          } else if (!clinchState.active && E.stunTimer <= 0 && E.hurtTimer <= 0 && E.checkTimer <= 0 && E.guardBrokenTimer <= 0 && !E.attackType) {
            const dist = Math.abs(E.x - P.x);
            aiDecisionCooldown -= dt * (E.enraged ? 1.18 : 1.0);
            const tScale = Number(ai.telegraphScale || 1.0);
            const comboRate = Number(ai.comboRate || 0.65);
            const dodgeRate = Number(ai.dodgeRate || 0.06);

            const atkSig = P.attackType ? `${P.attackType}:${P.comboStep}` : null;
            if (atkSig && dist < 145 && E.aiGuardEvaluatedAtk !== atkSig) {
              E.aiGuardEvaluatedAtk = atkSig;
              const isHeavyIncoming = ['kick', 'high_kick', 'knee', 'special'].includes(P.attackType);
              if (isHeavyIncoming && E.dashCooldown <= 0 && E.stamina >= 14 && Math.random() < dodgeRate) {
                triggerDash(E, -E.dir);
              } else {
                const parryBoost = E.enraged ? 0.08 : 0;
                const wantGuard = Math.random() < Math.min(0.92, (ai.guardRate || 0.25) + (ai.parryRate || 0.08) + parryBoost);
                if (wantGuard) {
                  E.aiGuardHoldTimer = 0.28 + Math.random() * 0.14;
                }
              }
            }

            const eSpeed = 235 * E.profile.combat_stats.moveSpeedMult * (E.isExhausted ? 0.88 : (E.enraged ? 1.10 : 1.0));
            if (E.aiGuardHoldTimer > 0 && E.y >= WORLD_FLOOR_Y && !E.isExhausted) {
              if (!E.wasGuarding) E.guardStartMs = now;
              E.wasGuarding = true;
              E.pose = 'guard';
            } else {
              E.wasGuarding = false;
              if (E.isExhausted && dist < 155) {
                E.x += (P.x > E.x ? -1 : 1) * eSpeed * 0.85 * dt;
                E.pose = 'walk';
              } else if (dist > 95) {
                if (Math.random() < ai.aggression || dist > 160) {
                  E.x += (P.x > E.x ? 1 : -1) * eSpeed * dt;
                  E.pose = 'walk';
                }
              } else {
                E.pose = 'idle';
              }
            }

            if (aiDecisionCooldown <= 0 && dist <= 140 && E.pose !== 'guard' && !E.isExhausted) {
              aiDecisionCooldown = (ai.reactionMs * (E.enraged ? 0.82 : 1.0)) / 1000;
              if (E.special >= 100 && Math.random() < ai.specialRate) {
                E.queuedAiAction = 'special';
                E.telegraphTimer = (P.profile.combat_stats.telegraphBonusMs * tScale) / 1000;
              } else if (E.comboStep === 1 && E.comboWindowTimer > 0 && Math.random() < comboRate) {
                const followUp = dist > 92 ? 'kick' : 'jab';
                launchAttack(E, followUp, { holdingBack: false, holdingForward: followUp === 'kick' && Math.random() < 0.35 });
              } else if (E.comboStep === 2 && E.comboWindowTimer > 0 && Math.random() < comboRate * 0.82) {
                launchAttack(E, 'kick', { holdingBack: false, holdingForward: dist >= 80 && dist <= 120 && Math.random() < 0.45 });
              } else if (dist <= 62 && P.y >= WORLD_FLOOR_Y && !P.attackType && E.stamina >= 24 && Math.random() < Math.max(0.22, ai.kneeBias)) {
                launchAttack(E, 'knee', { holdingBack: false });
              } else if (dist < 115 && P.pose === 'walk' && P.dir * (E.x - P.x) < 0 && Math.random() < 0.25) {
                E.queuedAiAction = 'kick';
                E.queuedAiBack = true;
                E.telegraphTimer = (P.profile.combat_stats.telegraphBonusMs * 0.75 * tScale) / 1000;
              } else if (Math.random() < ai.aggression) {
                const r = Math.random();
                const chosen = dist < 80 && r < ai.kneeBias
                  ? 'knee'
                  : (r < ai.kickBias + 0.25 ? 'kick' : 'jab');
                if (chosen !== 'jab') {
                  E.queuedAiAction = chosen;
                  E.queuedAiBack = false;
                  E.queuedAiForward = chosen === 'kick' && dist >= 85 && dist <= 120 && Math.random() < 0.35;
                  E.telegraphTimer = (P.profile.combat_stats.telegraphBonusMs * 0.85 * tScale) / 1000;
                } else {
                  launchAttack(E, 'jab', { holdingBack: false });
                }
              }
            }
            E.x = Math.max(60, Math.min(900, E.x));
          }

          // Colisão Corporal Sólida (ou limite contra o Saco de Pancadas no Treino)
          if (isTrainingMode) {
            P.x = Math.max(80, Math.min(bagState.x - 56, P.x));
            E.x = bagState.x;
          } else {
            const bodyDist = Math.abs(P.x - E.x);
            if (bodyDist < MIN_BODY_DIST) {
              const pushEach = (MIN_BODY_DIST - bodyDist) / 2;
              const sign = P.x <= E.x ? -1 : 1;
              P.x = Math.max(60, Math.min(900, P.x + sign * pushEach));
              E.x = Math.max(60, Math.min(900, E.x - sign * pushEach));
              const afterDist = Math.abs(P.x - E.x);
              if (afterDist < MIN_BODY_DIST) {
                if (P.x <= 61) E.x = Math.min(900, P.x + MIN_BODY_DIST);
                else if (P.x >= 899) E.x = Math.max(60, P.x - MIN_BODY_DIST);
                else if (E.x <= 61) P.x = Math.min(900, E.x + MIN_BODY_DIST);
                else if (E.x >= 899) P.x = Math.max(60, E.x - MIN_BODY_DIST);
              }
            }
          }

          // Verifica fim do round (desativado no modo Treino)
          if (!isTrainingMode && (P.hp <= 0 || E.hp <= 0 || roundTimer <= 0)) {
            statePhase = 'round_over';
            phaseTimer = 1.95;
            koSlowMoTimer = 0.55;
            hitstopTimer = Math.max(hitstopTimer, 0.14);
            triggerShake(13, 0.35);
            crowdFlashTimer = 0.85;
            if (E.hp <= 0 || (P.hp > 0 && roundTimer <= 0 && (P.hp / P.maxHp) >= (E.hp / E.maxHp))) {
              P.roundsWon++;
              if (P.hp >= P.maxHp) telemetry.perfect_rounds++;
              E.pose = E.hp <= 0 ? 'ko' : 'idle';
              bannerText = P.hp >= P.maxHp ? 'PERFECT!!' : (E.hp <= 0 ? 'NOCAUTE!' : 'FIM DO ROUND — VOCÊ VENCEU!');
              subBannerText = P.profile?.frase_vitoria ? `"${P.profile.frase_vitoria}"` : '';
            } else {
              E.roundsWon++;
              P.pose = P.hp <= 0 ? 'ko' : 'idle';
              bannerText = P.hp <= 0 ? 'VOCÊ CAIU!' : 'FIM DO ROUND — ADVERSÁRIO VENCEU!';
              subBannerText = '';
            }
            Sound8Bit.sfx('ko');
            Sound8Bit.sfx('crowd');
            haptic([70, 40, 110]);
          }
        }

        // ---------- Render Canvas (Cenário 100% Pixel Art 2.5D + Escala Arcade) ----------
        ctx.clearRect(0, 0, viewW, viewH);
        drawPixelBandedBackdrop(ctx, viewW, viewH, stageId);

        let targetCamX = 480;
        let targetZoom = 1;
        let floorScreenY = Math.round(viewH * 0.79);
        const minX = Math.min(P.x, E.x);
        const maxX = Math.max(P.x, E.x);
        const midX = (minX + maxX) / 2;
        if (isPortrait) {
          const desiredSpan = Math.min(960, Math.max(430, (maxX - minX) + 210));
          targetZoom = Math.min(1.18, viewW / desiredSpan);
          const halfSpan = (viewW / targetZoom) / 2;
          targetCamX = halfSpan >= 480 ? 480 : Math.max(halfSpan, Math.min(960 - halfSpan, midX));
          floorScreenY = Math.round(viewH * 0.67);
        } else {
          const desiredSpan = Math.min(960, Math.max(540, (maxX - minX) + 320));
          const fitZoom = Math.min(1.14, Math.max(0.94, viewW / desiredSpan));
          targetZoom = Math.max(0.88, Math.min(fitZoom, (viewH - 96) / 365));
          const halfSpan = (viewW / targetZoom) / 2;
          targetCamX = halfSpan >= 480 ? 480 : Math.max(halfSpan, Math.min(960 - halfSpan, midX));
          floorScreenY = Math.round(viewH * 0.79);
        }
        smoothCamX += (targetCamX - smoothCamX) * Math.min(1, dt * 8);
        smoothCamZoom += (targetZoom - smoothCamZoom) * Math.min(1, dt * 8);

        const shakeX = shakeTime > 0 ? (Math.random() - 0.5) * shakeIntensity * 2 : 0;
        const shakeY = shakeTime > 0 ? (Math.random() - 0.5) * shakeIntensity * 1.5 : 0;

        const animT = now / 1000;
        ctx.save();
        ctx.translate(viewW / 2 + shakeX, floorScreenY + shakeY);
        ctx.scale(smoothCamZoom, smoothCamZoom);
        ctx.translate(-smoothCamX, -WORLD_FLOOR_Y);

        if (isTrainingMode || stageId === 'academia') {
          drawGymStage(ctx, WORLD_FLOOR_Y, animT, crowdFlashTimer);
        } else {
          drawArenaStadiumStage(ctx, stageId, WORLD_FLOOR_Y, animT, crowdFlashTimer, ropeBounce);
        }

        for (let i = strikeTrails.length - 1; i >= 0; i--) {
          const tr = strikeTrails[i];
          tr.life -= rawDt;
          if (tr.life <= 0) { strikeTrails.splice(i, 1); continue; }
          ctx.save();
          ctx.globalAlpha = Math.max(0, tr.life / tr.maxLife);
          ctx.strokeStyle = tr.color;
          ctx.lineWidth = tr.kind === 'special' ? 7 : 5;
          ctx.beginPath();
          if (tr.kind === 'kick' || tr.kind === 'high_kick') {
            ctx.arc(tr.x, tr.y - (tr.kind === 'high_kick' ? 28 : 0), 44, tr.dir === 1 ? -1.1 : 2.1, tr.dir === 1 ? 0.5 : 4.2);
          } else if (tr.kind === 'elbow' || tr.kind === 'knee' || tr.kind === 'spinning_elbow') {
            ctx.arc(tr.x, tr.y, 28, tr.dir === 1 ? -0.9 : 2.2, tr.dir === 1 ? 0.7 : 3.9);
          } else {
            const len = tr.kind === 'teep' ? 68 : (tr.kind === 'cross' ? 56 : 44);
            ctx.moveTo(tr.x, tr.y);
            ctx.lineTo(tr.x + tr.dir * len, tr.y);
          }
          ctx.stroke();
          ctx.restore();
        }

        const showIntroMongkon = statePhase === 'intro';
        const isPlayerShadow = isShadowMasterProfile(P.profile);
        const isEnemyShadow = isShadowMasterProfile(E.profile);
        ctx.imageSmoothingEnabled = false;
        drawPixelFighter(ctx, {
          x: P.x, y: P.y, dir: P.dir, facing: P.dir, scale: 4.35, pose: P.pose, attackPhase: P.attackPhase,
          groundOffset: Math.max(0, WORLD_FLOOR_Y - P.y),
          isShadowBoss: isPlayerShadow,
          prajiedCor: P.profile.prajied_cor, prajiedCorSec: P.profile.prajied_cor_sec || P.profile.prajied_cor,
          luvaCor: P.profile.luva_cor, tomPele: P.profile.tom_pele, cabelo: P.profile.cabelo || null,
          genero: P.profile.genero,
          showMongkon: Boolean(showIntroMongkon || P.profile.show_mongkon || P.profile.is_boss_semanal || P.profile.prajied_nome === 'Instrutor'),
          emRitmoTreino: P.profile.em_ritmo_treino,
          shortEstilo: P.profile.short_equipado || 'padrao', isBeltHolder: Boolean(P.profile.is_belt_holder),
          isHurt: P.hurtTimer > 0, isStunned: P.stunTimer > 0,
          isParryGlow: (now - P.guardStartMs) <= P.profile.combat_stats.parryWindowMs && P.pose === 'guard',
          isExhausted: P.isExhausted, hpPct: P.hp / P.maxHp, isDashing: P.dashTimer > 0,
          animT
        });
        if (isTrainingMode) {
          drawHeavyPunchingBag(ctx, bagState, WORLD_FLOOR_Y);
        } else {
          drawPixelFighter(ctx, {
            x: E.x, y: E.y, dir: E.dir, facing: E.dir, scale: isEnemyShadow ? 4.62 : 4.35, pose: E.pose, attackPhase: E.attackPhase,
            groundOffset: Math.max(0, WORLD_FLOOR_Y - E.y),
            isShadowBoss: isEnemyShadow,
            prajiedCor: enemyPalette.prajiedCor || E.profile.prajied_cor,
            prajiedCorSec: enemyPalette.prajiedCorSec || E.profile.prajied_cor_sec || E.profile.prajied_cor,
            luvaCor: enemyPalette.luvaCor, tomPele: E.profile.tom_pele, cabelo: E.profile.cabelo || null,
            genero: E.profile.genero,
            showMongkon: Boolean(showIntroMongkon || isEnemyShadow || E.profile.show_mongkon || E.profile.is_boss_semanal || E.profile.prajied_nome === 'Instrutor'),
            emRitmoTreino: E.profile.em_ritmo_treino,
            shortEstilo: enemyPalette.shortEstilo, isBeltHolder: Boolean(E.profile.is_belt_holder),
            isHurt: E.hurtTimer > 0, isStunned: E.stunTimer > 0,
            telegraphWarning: E.telegraphTimer > 0,
            isExhausted: E.isExhausted, hpPct: E.hp / E.maxHp, isDashing: E.dashTimer > 0,
            animT
          });
        }

        for (let i = particles.length - 1; i >= 0; i--) {
          const pt = particles[i];
          pt.x += pt.vx * rawDt; pt.y += pt.vy * rawDt; pt.vy += 450 * rawDt; pt.life -= rawDt;
          if (pt.life <= 0) { particles.splice(i, 1); continue; }
          ctx.fillStyle = pt.color;
          ctx.fillRect(Math.round(pt.x), Math.round(pt.y), 6, 6);
        }
        for (let i = floatTexts.length - 1; i >= 0; i--) {
          const ft = floatTexts[i];
          ft.y -= 35 * rawDt; ft.life -= rawDt;
          if (ft.life <= 0) { floatTexts.splice(i, 1); continue; }
          ctx.font = 'bold 26px VT323, monospace';
          ctx.textAlign = 'center';
          ctx.fillStyle = '#000';
          ctx.fillText(ft.text, ft.x + 2, ft.y + 2);
          ctx.fillStyle = ft.color;
          ctx.fillText(ft.text, ft.x, ft.y);
        }

        ctx.restore();

        const drawHudBar = (x, y, w, h, pct, fill, alignRight = false) => {
          ctx.fillStyle = '#090d16';
          ctx.fillRect(x - 2, y - 2, w + 4, h + 4);
          ctx.fillStyle = '#1e293b';
          ctx.fillRect(x, y, w, h);
          const fw = Math.max(0, Math.round(w * pct));
          const drawX = alignRight ? (x + w - fw) : x;
          ctx.fillStyle = fill;
          ctx.fillRect(drawX, y, fw, h);
          if (fw > 2 && h >= 6) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
            ctx.fillRect(drawX, y, fw, 2);
          }
        };

        const padX = isPortrait ? 18 : 32;
        const hudTop = isTrainingMode ? (isPortrait ? 82 : 54) : (isPortrait ? 48 : 42);
        const timerW = isPortrait ? 58 : 72;
        const timerH = isPortrait ? 40 : 48;
        const timerX = Math.round((viewW - timerW) / 2);
        const barMaxW = Math.max(120, timerX - padX - (isPortrait ? 12 : 34));
        const hpH = isPortrait ? 18 : 22;
        const stamW = Math.round(barMaxW * 0.72);
        const specW = Math.round(barMaxW * 0.56);

        drawHudBar(padX, hudTop, barMaxW, hpH, P.hp / P.maxHp, P.hp / P.maxHp > 0.35 ? '#22c55e' : '#ef4444');
        drawHudBar(padX, hudTop + hpH + 4, stamW, 9, P.stamina / P.maxStamina, P.isExhausted ? '#f97316' : '#38bdf8');
        drawHudBar(padX, hudTop + hpH + 16, specW, 7, P.special / 100, P.special >= 100 ? '#ffe34d' : '#f59e0b');

        if (isTrainingMode) {
          const panelW = Math.max(150, barMaxW + 10);
          const panelX = viewW - padX - panelW;
          ctx.fillStyle = 'rgba(11, 12, 16, 0.85)';
          ctx.fillRect(panelX, hudTop - 4, panelW, isPortrait ? 60 : 66);
          ctx.strokeStyle = '#34d399';
          ctx.lineWidth = 2;
          ctx.strokeRect(panelX, hudTop - 4, panelW, isPortrait ? 60 : 66);
          ctx.textAlign = 'right';
          ctx.font = `bold ${isPortrait ? 16 : 19}px VT323, monospace`;
          ctx.fillStyle = '#34d399';
          ctx.fillText(`SACO: ${trainingStats.lastMove}`, viewW - padX - 8, hudTop + 14, panelW - 14);
          ctx.fillStyle = '#ffe34d';
          ctx.fillText(`COMBO: ${trainingStats.currentHits}x (MAX ${trainingStats.maxHits}x)`, viewW - padX - 8, hudTop + 34, panelW - 14);
          ctx.fillStyle = '#f8fafc';
          ctx.fillText(`DANO: ${trainingStats.comboDamage} • TOTAL: ${trainingStats.totalDamage}`, viewW - padX - 8, hudTop + 53, panelW - 14);

          ctx.font = `bold ${isPortrait ? 19 : 22}px VT323, monospace`;
          ctx.fillStyle = '#f8fafc';
          ctx.textAlign = 'left';
          ctx.fillText(`${P.profile.nome_curto} • ACADEMIA`, padX, hudTop + hpH + 42);

          const mm = String(Math.floor(trainingStats.elapsedSec / 60)).padStart(2, '0');
          const ss = String(Math.floor(trainingStats.elapsedSec % 60)).padStart(2, '0');
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(timerX - 6, hudTop - 4, timerW + 12, timerH);
          ctx.strokeStyle = '#34d399';
          ctx.lineWidth = 3;
          ctx.strokeRect(timerX - 6, hudTop - 4, timerW + 12, timerH);
          ctx.font = `bold ${isPortrait ? 24 : 30}px VT323, monospace`;
          ctx.fillStyle = '#34d399';
          ctx.textAlign = 'center';
          ctx.fillText(`${mm}:${ss}`, viewW / 2, hudTop + (isPortrait ? 24 : 28));
        } else {
          const rightBarX = viewW - padX - barMaxW;
          drawHudBar(rightBarX, hudTop, barMaxW, hpH, E.hp / E.maxHp, E.hp / E.maxHp > 0.35 ? '#22c55e' : '#ef4444', true);
          drawHudBar(viewW - padX - stamW, hudTop + hpH + 4, stamW, 9, E.stamina / E.maxStamina, E.isExhausted ? '#f97316' : '#38bdf8', true);
          drawHudBar(viewW - padX - specW, hudTop + hpH + 16, specW, 7, E.special / 100, E.special >= 100 ? '#ffe34d' : '#f59e0b', true);

          ctx.font = `bold ${isPortrait ? 19 : 22}px VT323, monospace`;
          ctx.fillStyle = '#e62429';
          ctx.fillRect(padX, hudTop + hpH + 29, 10, 10);
          ctx.fillStyle = '#f8fafc';
          ctx.textAlign = 'left';
          ctx.fillText(`${P.profile.nome_curto} (${Math.ceil(P.hp)}/${P.maxHp})${P.isExhausted ? ' • OFEGANTE' : ''}`, padX + 14, hudTop + hpH + 41);
          ctx.fillStyle = '#3b82f6';
          ctx.fillRect(viewW - padX - 10, hudTop + hpH + 29, 10, 10);
          ctx.fillStyle = '#f8fafc';
          ctx.textAlign = 'right';
          ctx.fillText(`${E.isExhausted ? 'OFEGANTE • ' : ''}(${Math.ceil(E.hp)}/${E.maxHp}) ${E.profile.nome_curto}`, viewW - padX - 14, hudTop + hpH + 41);

          for (let r = 0; r < roundsToWin; r++) {
            ctx.fillStyle = r < P.roundsWon ? '#ffe34d' : '#334155';
            ctx.fillRect(timerX - 18 - r * 16, hudTop + timerH + 6, 11, 11);
            ctx.fillStyle = r < E.roundsWon ? '#ffe34d' : '#334155';
            ctx.fillRect(timerX + timerW + 7 + r * 16, hudTop + timerH + 6, 11, 11);
          }

          if (isTowerMode) {
            ctx.font = 'bold 18px VT323, monospace';
            ctx.fillStyle = '#ffe34d';
            ctx.textAlign = 'center';
            ctx.fillText(`TORRE ANDAR ${towerFloor}/5`, viewW / 2, hudTop + timerH + 22);
          }

          ctx.fillStyle = '#0f172a';
          ctx.fillRect(timerX, hudTop - 4, timerW, timerH);
          ctx.strokeStyle = '#ffe34d';
          ctx.lineWidth = 3;
          ctx.strokeRect(timerX, hudTop - 4, timerW, timerH);
          ctx.font = `bold ${isPortrait ? 34 : 42}px VT323, monospace`;
          ctx.fillStyle = '#ffe34d';
          ctx.textAlign = 'center';
          ctx.fillText(String(Math.ceil(roundTimer)).padStart(2, '0'), viewW / 2, hudTop + (isPortrait ? 27 : 32));
        }

        if (statePhase === 'intro' || statePhase === 'round_over') {
          const bw = Math.min(viewW - 40, 580);
          const bh = subBannerText ? 92 : 76;
          const bx = (viewW - bw) / 2;
          const by = Math.max(hudTop + 70, floorScreenY - 195);
          ctx.fillStyle = 'rgba(7, 9, 19, 0.82)';
          ctx.fillRect(bx, by, bw, bh);
          ctx.strokeStyle = '#ffe34d';
          ctx.strokeRect(bx, by, bw, bh);
          ctx.font = `bold ${isPortrait ? 32 : 44}px VT323, monospace`;
          ctx.fillStyle = '#ffe34d';
          ctx.fillText(bannerText, viewW / 2, by + 46, bw - 24);
          if (subBannerText) {
            ctx.font = `bold ${isPortrait ? 18 : 22}px VT323, monospace`;
            ctx.fillStyle = '#f8fafc';
            ctx.fillText(subBannerText, viewW / 2, by + 76, bw - 24);
          }
        }

        rafId = requestAnimationFrame(tick);
      };

      rafId = requestAnimationFrame(tick);
    }

    // ---------- Teclado e Touch / Pointer ----------
    const lastKeyTap = { left: 0, right: 0 };
    window.addEventListener('keydown', (e) => {
      if (!fightScreenEl?.classList.contains('active') || !fightInstance) return;
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' '].includes(e.key)) e.preventDefault();
      const nowTap = performance.now();
      if ((e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') && !e.repeat) {
        if (e.shiftKey || (nowTap - lastKeyTap.left) < 260) {
          fightInstance.triggerDash(-1);
          lastKeyTap.left = 0;
        } else {
          lastKeyTap.left = nowTap;
        }
        inputState.left = true;
      }
      if ((e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') && !e.repeat) {
        if (e.shiftKey || (nowTap - lastKeyTap.right) < 260) {
          fightInstance.triggerDash(1);
          lastKeyTap.right = 0;
        } else {
          lastKeyTap.right = nowTap;
        }
        inputState.right = true;
      }
      if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') inputState.guard = true;
      if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') fightInstance.triggerPlayerAction('jump');
      if (e.key === 'j' || e.key === 'J') fightInstance.triggerPlayerAction('jab');
      if (e.key === 'k' || e.key === 'K') fightInstance.triggerPlayerAction('kick');
      if (e.key === 'l' || e.key === 'L') fightInstance.triggerPlayerAction('knee');
      if (e.key === ' ') fightInstance.triggerPlayerAction('special');
      if (/^[1-9]$/.test(e.key)) {
        fightInstance.selectSpecial(parseInt(e.key, 10) - 1, true);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') inputState.left = false;
      if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') inputState.right = false;
      if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') inputState.guard = false;
    });

    function applyArenaAnalogPointer(e) {
      if (!arenaAnalogBase) return;
      const rect = arenaAnalogBase.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const maxRadius = Math.max(24, rect.width * 0.32);
      let dx = e.clientX - cx;
      let dy = e.clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > maxRadius && dist > 0) {
        dx = (dx / dist) * maxRadius;
        dy = (dy / dist) * maxRadius;
      }
      arenaAnalog.x = dx / maxRadius;
      arenaAnalog.y = dy / maxRadius;

      if (arenaAnalog.y < -0.45 && !arenaAnalog.jumpConsumed) {
        arenaAnalog.jumpConsumed = true;
        if (fightInstance) fightInstance.triggerPlayerAction('jump');
      } else if (arenaAnalog.y >= -0.30) {
        arenaAnalog.jumpConsumed = false;
      }

      if (Math.abs(arenaAnalog.x) > 0.82 && !arenaAnalog.flickConsumed) {
        const flickDir = arenaAnalog.x > 0 ? 1 : -1;
        const nowFlick = performance.now();
        if (arenaAnalog.lastTapDir === flickDir && (nowFlick - arenaAnalog.lastReleaseMs) < 240) {
          arenaAnalog.flickConsumed = true;
          if (fightInstance) fightInstance.triggerDash(flickDir);
        }
        arenaAnalog.lastTapDir = flickDir;
      } else if (Math.abs(arenaAnalog.x) < 0.35) {
        arenaAnalog.flickConsumed = false;
      }
      updateArenaAnalogVisual(arenaAnalog.x, arenaAnalog.y, maxRadius);
    }

    if (arenaAnalogBase) {
      arenaAnalogBase.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        Sound8Bit.init();
        arenaAnalog.active = true;
        arenaAnalog.pointerId = e.pointerId;
        arenaAnalog.flickConsumed = false;
        if (typeof arenaAnalogBase.setPointerCapture === 'function') {
          try { arenaAnalogBase.setPointerCapture(e.pointerId); } catch {}
        }
        applyArenaAnalogPointer(e);
      });
      arenaAnalogBase.addEventListener('pointermove', (e) => {
        if (!arenaAnalog.active || e.pointerId !== arenaAnalog.pointerId) return;
        e.preventDefault();
        applyArenaAnalogPointer(e);
      });
      const finishAnalogTouch = (e) => {
        if (e.pointerId === arenaAnalog.pointerId) {
          arenaAnalog.lastReleaseMs = performance.now();
          resetArenaAnalog();
        }
      };
      arenaAnalogBase.addEventListener('pointerup', finishAnalogTouch);
      arenaAnalogBase.addEventListener('pointercancel', finishAnalogTouch);
      arenaAnalogBase.addEventListener('lostpointercapture', () => {
        arenaAnalog.lastReleaseMs = performance.now();
        resetArenaAnalog();
      });
    }

    document.querySelectorAll('[data-tap]').forEach(btn => {
      const act = btn.getAttribute('data-tap');
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        Sound8Bit.init();
        if (!btn.disabled) btn.classList.add('is-down');
        if (fightInstance) fightInstance.triggerPlayerAction(act);
      });
      const release = (e) => {
        if (e) e.stopPropagation();
        btn.classList.remove('is-down');
      };
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('pointerleave', release);
    });

    window.addEventListener('blur', resetArenaControls);

    return {
      startCombat,
      stopCombat,
      resetControls: resetArenaControls,
      isFighting: () => Boolean(fightInstance)
    };
  }

  window.ArenaEngine = {
    ATTACK_DEFS,
    makeFighterActor,
    createController
  };
})();
