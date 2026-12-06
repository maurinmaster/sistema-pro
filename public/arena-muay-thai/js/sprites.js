(() => {
  const SKIN_COLORS = {
    branca: { skin: '#f5c6a5', shadow: '#d69d79' },
    negra: { skin: '#8d5524', shadow: '#5e3512' }
  };

  const SHORT_STYLES = {
    padrao: { base: null, trim: '#f8fafc', stripe: null },
    tailandes: { base: '#1d4ed8', trim: '#ef4444', stripe: '#f8fafc' },
    tigre: { base: '#f97316', trim: '#0f172a', stripe: '#0f172a' },
    preto_ouro: { base: '#111827', trim: '#facc15', stripe: '#eab308' },
    campeao_dourado: { base: '#eab308', trim: '#b91c1c', stripe: '#fef08a' }
  };

  function drawPixelFighter(ctx, cfg) {
    const {
      x, y, dir = 1, scale = 3.2,
      pose = 'idle', attackPhase = null,
      prajiedCor = '#e2e8f0', luvaCor = '#ef4444',
      tomPele = 'branca', genero = 'M', showMongkon = false, emRitmoTreino = false,
      shortEstilo = 'padrao', isBeltHolder = false,
      isHurt = false, isStunned = false, isParryGlow = false,
      isExhausted = false, hpPct = 1, isDashing = false,
      telegraphWarning = false, animT = 0
    } = cfg;

    ctx.save();
    ctx.translate(Math.round(x), Math.round(y));
    ctx.scale(dir * scale, scale);

    const skinSet = SKIN_COLORS[tomPele === 'negra' ? 'negra' : 'branca'];
    const skin = isHurt ? '#fca5a5' : skinSet.skin;
    const glove = luvaCor || '#ef4444';
    const shortPalette = SHORT_STYLES[shortEstilo] || SHORT_STYLES.padrao;
    const shorts = shortPalette.base || glove;
    const tired = isExhausted || hpPct < 0.30;
    const gingaRate = tired ? 4.2 : 6.5;
    const gingaSin = Math.sin(animT * gingaRate);
    const bob = pose === 'idle'
      ? gingaSin * (tired ? 1.25 : 0.9)
      : (pose === 'walk' ? Math.sin(animT * 14) * 1.2 : 0);
    const guardDrop = tired ? 2.2 : 0;
    const torsoLean = isDashing ? 2.5 : (attackPhase === 'windup' ? -2 : (attackPhase === 'active' && (pose === 'cross' || pose === 'elbow' || pose === 'knee' || pose === 'special' || pose === 'flying_knee' || pose === 'spinning_elbow' || pose === 'clinch') ? 2.5 : 0));

    // Aura sutil de Em Ritmo de Treino (+5% fôlego por frequência real)
    if (emRitmoTreino) {
      ctx.fillStyle = 'rgba(249, 115, 22, 0.32)';
      ctx.fillRect(-12, -3, 24, 4);
    }

    // Sombra no chão
    ctx.fillStyle = isDashing ? 'rgba(56,189,248,0.35)' : 'rgba(0,0,0,0.45)';
    ctx.fillRect(-10, -2, 20, 3);

    if (telegraphWarning) {
      ctx.fillStyle = '#ffe34d';
      ctx.fillRect(-3, -44, 6, 6);
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(-1, -43, 2, 4);
    }

    if (pose === 'ko') {
      ctx.fillStyle = skin;
      ctx.fillRect(-16, -8, 12, 8);
      ctx.fillStyle = shorts;
      ctx.fillRect(-4, -8, 10, 7);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(6, -7, 10, 5);
      ctx.restore();
      return;
    }

    // Pernas (inclui ginga, check, teep frontal, chute alto e fases)
    ctx.fillStyle = skin;
    if (pose === 'check') {
      ctx.fillRect(-5, -13, 4, 13);
      ctx.fillRect(3, -24, 4, 11);
      ctx.fillRect(3, -24, 7, 4);
    } else if (pose === 'kick') {
      ctx.fillRect(-5, -13, 4, 13);
      if (attackPhase === 'windup') {
        ctx.fillRect(1, -18, 6, 5);
        ctx.fillRect(1, -14, 4, 7);
      } else if (attackPhase === 'recovery') {
        ctx.fillRect(2, -16, 10, 4);
      } else {
        ctx.fillRect(3, -18, 16, 4);
        ctx.fillStyle = '#fde68a';
        ctx.fillRect(17, -18, 3, 4);
      }
    } else if (pose === 'high_kick') {
      ctx.fillRect(-5, -13, 4, 13);
      if (attackPhase === 'windup') {
        ctx.fillRect(1, -21, 5, 6);
        ctx.fillRect(1, -15, 4, 6);
      } else if (attackPhase === 'recovery') {
        ctx.fillRect(2, -24, 9, 4);
      } else {
        ctx.fillRect(2, -29, 15, 4);
        ctx.fillStyle = '#fde047';
        ctx.fillRect(15, -31, 4, 5);
      }
    } else if (pose === 'teep') {
      ctx.fillRect(-5, -13, 4, 13);
      if (attackPhase === 'windup') {
        ctx.fillRect(1, -20, 5, 6);
        ctx.fillRect(1, -14, 4, 6);
      } else if (attackPhase === 'recovery') {
        ctx.fillRect(2, -19, 9, 4);
      } else {
        ctx.fillRect(3, -21, 17, 4);
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(19, -22, 3, 6);
      }
    } else if (pose === 'knee' || pose === 'flying_knee') {
      ctx.fillRect(-5, -13, 4, 13);
      if (attackPhase === 'windup') {
        ctx.fillRect(2, -16, 6, 4);
        ctx.fillRect(6, -13, 4, 6);
      } else {
        const ext = attackPhase === 'recovery' ? 5 : 9;
        ctx.fillRect(3, -21, ext, 5);
        ctx.fillRect(ext, -17, 4, 8);
      }
    } else if (pose === 'idle') {
      const lift = gingaSin > 0.25 ? 2.2 : 0;
      ctx.fillRect(-5, -13, 4, 13);
      ctx.fillRect(3, -13 - lift, 4, 13 - lift * 0.5);
    } else {
      const stride = pose === 'walk' ? Math.sin(animT * 14) * 3.2 : (isDashing ? 4 : 0);
      ctx.fillRect(-5 - stride, -13, 4, 13);
      ctx.fillRect(2 + stride, -13, 4, 13);
    }

    // Short de Muay Thai personalizado
    ctx.fillStyle = shorts;
    ctx.fillRect(-6 + torsoLean * 0.4, -18 + bob, 13, 6);
    ctx.fillStyle = shortPalette.trim;
    ctx.fillRect(-6 + torsoLean * 0.4, -18 + bob, 13, 2);
    if (shortPalette.stripe) {
      ctx.fillStyle = shortPalette.stripe;
      ctx.fillRect(-5 + torsoLean * 0.4, -16 + bob, 2, 4);
      ctx.fillRect(3 + torsoLean * 0.4, -16 + bob, 2, 4);
    }
    if (isBeltHolder) {
      ctx.fillStyle = '#facc15';
      ctx.fillRect(-6 + torsoLean * 0.4, -19 + bob, 13, 2);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(-1 + torsoLean * 0.4, -20 + bob, 3, 3);
    }

    // Tronco (+ top esportivo se feminino)
    ctx.fillStyle = skin;
    ctx.fillRect(-6 + torsoLean, -29 + bob, 12, 11);
    if (String(genero || 'M').toUpperCase() === 'F') {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(-6 + torsoLean, -27 + bob, 12, 4);
    }

    // Prajied no braço (faixa colorida visível)
    ctx.fillStyle = prajiedCor || '#e2e8f0';
    ctx.fillRect(-7 + torsoLean, -26 + bob, 4, 3);

    // Cabeça, Cabelo (masculino/feminino) e Mongkon na entrada do round
    ctx.fillStyle = skin;
    ctx.fillRect(-5 + torsoLean, -38 + bob, 10, 9);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(-5 + torsoLean, -39 + bob, 10, 3);
    if (String(genero || 'M').toUpperCase() === 'F') {
      ctx.fillRect(-8 + torsoLean, -38 + bob, 3, 7);
      ctx.fillRect(-9 + torsoLean, -35 + bob, 2, 6);
    }
    if (showMongkon) {
      ctx.fillStyle = prajiedCor || '#ffe34d';
      ctx.fillRect(-6 + torsoLean, -40 + bob, 12, 2.5);
      ctx.fillRect(-9 + torsoLean, -41 + bob, 4, 2);
    } else {
      ctx.fillStyle = prajiedCor || '#ffe34d';
      ctx.fillRect(-5 + torsoLean, -37 + bob, 10, 1.5);
    }
    // Olho
    ctx.fillStyle = '#090d16';
    ctx.fillRect(2 + torsoLean, -35 + bob, 2, 2);

    // Gotículas de suor quando cansado ou com HP baixo
    if (tired) {
      const sweatDrop = (animT * 20) % 6;
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(-3 + torsoLean, -36 + sweatDrop, 1.5, 2.5);
    }

    // Braço / Luvas em 3 fases
    ctx.fillStyle = skin;
    if (pose === 'guard' || pose === 'check') {
      ctx.fillRect(3, -33 + bob + guardDrop, 4, 8);
      ctx.fillStyle = isParryGlow ? '#38bdf8' : glove;
      ctx.fillRect(3, -35 + bob + guardDrop, 6, 6);
    } else if (pose === 'clinch') {
      ctx.fillRect(3 + torsoLean, -33 + bob, 10, 4);
      ctx.fillStyle = '#f97316';
      ctx.fillRect(11 + torsoLean, -35 + bob, 5, 6);
    } else if (pose === 'guard_break') {
      ctx.fillRect(-10, -29 + bob, 5, 4);
      ctx.fillRect(6, -29 + bob, 5, 4);
      ctx.fillStyle = glove;
      ctx.fillRect(-12, -30 + bob, 5, 5);
      ctx.fillRect(9, -30 + bob, 5, 5);
    } else if (pose === 'jab' || pose === 'cross') {
      const isCross = pose === 'cross';
      if (attackPhase === 'windup') {
        ctx.fillRect(-4, -27 + bob, 7, 3);
        ctx.fillStyle = glove;
        ctx.fillRect(1, -29 + bob, 6, 5);
      } else if (attackPhase === 'recovery') {
        ctx.fillRect(3, -28 + bob, 7, 3);
        ctx.fillStyle = glove;
        ctx.fillRect(9, -29 + bob, 5, 5);
      } else {
        const reach = isCross ? 14 : 11;
        ctx.fillRect(3 + torsoLean, -28 + bob, reach, 3);
        ctx.fillStyle = isCross ? '#fb923c' : glove;
        ctx.fillRect(2 + torsoLean + reach, -30 + bob, 6, 5);
      }
    } else if (pose === 'elbow' || pose === 'spinning_elbow') {
      if (attackPhase === 'windup') {
        ctx.fillRect(-3, -29 + bob, 7, 4);
        ctx.fillStyle = glove;
        ctx.fillRect(-4, -33 + bob, 5, 5);
      } else if (attackPhase === 'recovery') {
        ctx.fillRect(2, -30 + bob, 6, 4);
        ctx.fillStyle = glove;
        ctx.fillRect(4, -33 + bob, 5, 5);
      } else {
        ctx.fillRect(2 + torsoLean, -31 + bob, 10, 4);
        ctx.fillStyle = pose === 'spinning_elbow' ? '#c084fc' : '#f8fafc';
        ctx.fillRect(10 + torsoLean, -32 + bob, 4, 4);
        ctx.fillStyle = glove;
        ctx.fillRect(3 + torsoLean, -34 + bob, 5, 4);
      }
    } else if (pose === 'special' || pose === 'flying_knee') {
      if (attackPhase === 'windup') {
        ctx.fillRect(-5, -30 + bob, 8, 4);
        ctx.fillStyle = '#ffe34d';
        ctx.fillRect(-6, -32 + bob, 6, 6);
      } else {
        ctx.fillRect(3 + torsoLean, -31 + bob, 13, 4);
        ctx.fillStyle = '#ffe34d';
        ctx.fillRect(15 + torsoLean, -32 + bob, 7, 6);
      }
    } else {
      ctx.fillRect(-7 + torsoLean, -25 + bob + guardDrop * 0.5, 3, 5);
      ctx.fillRect(4 + torsoLean, -27 + bob + guardDrop, 4, 5);
      ctx.fillStyle = glove;
      ctx.fillRect(6 + torsoLean, -29 + bob + guardDrop, 5, 5);
      ctx.fillRect(-6 + torsoLean, -24 + bob + guardDrop * 0.5, 4, 4);
    }

    if (isStunned || pose === 'guard_break') {
      ctx.fillStyle = '#ffe34d';
      const sx = Math.sin(animT * 18) * 5;
      ctx.fillRect(sx - 1, -43, 2, 2);
      ctx.fillRect(-sx - 1, -43, 2, 2);
    }

    ctx.restore();
  }

  window.ArenaSprites = { SKIN_COLORS, drawPixelFighter };
})();
