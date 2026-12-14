(() => {
  const GRID_SIZE = 48;
  const SPRITE_SIZE = 64;
  const ANCHOR_X = 30;
  const ANCHOR_Y = 59;
  const OUTLINE_HEX = '#0a0a0e';

  const SKIN_COLORS = {
    branca: { light: '#ffe4cc', skin: '#f3be94', shadow: '#c9885f', deepShadow: '#8d5536' },
    parda: { light: '#dfa16c', skin: '#b97846', shadow: '#844c26', deepShadow: '#542c13' },
    negra: { light: '#ae703e', skin: '#824a21', shadow: '#542a0e', deepShadow: '#311505' }
  };

  const SHORT_STYLES = {
    padrao: { base: null, trim: '#ffffff', stripe: null },
    tailandes: { base: '#1d4ed8', trim: '#e62429', stripe: '#ffffff' },
    tigre: { base: '#f97316', trim: '#111827', stripe: '#f5b800' },
    preto_ouro: { base: '#161822', trim: '#f5b800', stripe: '#fde047' },
    campeao_dourado: { base: '#f5b800', trim: '#e62429', stripe: '#ffffff' }
  };

  const HAIR_PALETTES = [
    { light: '#475569', base: '#1e2436', shadow: '#0d1019', deepShadow: '#06070c' }, // 0: Preto 16-bit
    { light: '#8b5431', base: '#593319', shadow: '#361c0b', deepShadow: '#1e0e05' }, // 1: Castanho
    { light: '#fef08a', base: '#eab308', shadow: '#a16207', deepShadow: '#6b3e04' }, // 2: Loiro arcade
    { light: '#fca5a5', base: '#b91c1c', shadow: '#7f1d1d', deepShadow: '#450a0a' }  // 3: Carmesim
  ];

  const DEFAULT_SPRITE_META = {
    frameWidth: 48,
    frameHeight: 48,
    framesPerRow: 4,
    stateRows: {
      IDLE: 0,
      PUNCH: 1,
      KICK: 2,
      SPECIAL: 3,
      HIT: 4,
      KO: 5
    }
  };

  const spriteSheetCache = new Map();

  function parseHexRgb(hex) {
    const clean = String(hex || '').trim().replace('#', '');
    if (clean.length === 3) {
      return {
        r: parseInt(clean[0] + clean[0], 16) || 0,
        g: parseInt(clean[1] + clean[1], 16) || 0,
        b: parseInt(clean[2] + clean[2], 16) || 0
      };
    }
    if (clean.length === 6) {
      return {
        r: parseInt(clean.slice(0, 2), 16) || 0,
        g: parseInt(clean.slice(2, 4), 16) || 0,
        b: parseInt(clean.slice(4, 6), 16) || 0
      };
    }
    return { r: 220, g: 38, b: 38 };
  }

  function rgbToHex(r, g, b) {
    const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
    return '#' + [clamp(r), clamp(g), clamp(b)].map(v => v.toString(16).padStart(2, '0')).join('');
  }

  function shadeHex(hex, pct = 0) {
    const { r, g, b } = parseHexRgb(hex);
    if (pct >= 0) {
      return rgbToHex(
        r + (255 - r) * pct,
        g + (255 - g) * pct,
        b + (255 - b) * pct
      );
    }
    const f = 1 + pct;
    return rgbToHex(r * f, g * f, b * f);
  }

  function buildThreeTone(baseHex) {
    const safe = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(baseHex || '').trim()) ? baseHex.trim() : '#e62429';
    return {
      light: shadeHex(safe, 0.30),
      base: safe,
      shadow: shadeHex(safe, -0.34),
      deepShadow: shadeHex(safe, -0.58)
    };
  }

  function buildFourTone(baseHex) {
    return buildThreeTone(baseHex);
  }

  function pxRect(ctx, x, y, w, h, color) {
    if (!color || w <= 0 || h <= 0) return;
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  function resolveSkinSet(tomPele) {
    const key = String(tomPele || 'branca').toLowerCase().trim();
    if (key === 'negra' || key === 'escura') return SKIN_COLORS.negra;
    if (key === 'parda' || key === 'morena') return SKIN_COLORS.parda;
    return SKIN_COLORS.branca;
  }

  function resolveHairConfig(cabelo, genero) {
    const raw = String(cabelo || '').toLowerCase().trim();
    const isFem = String(genero || 'M').toUpperCase() === 'F';
    const numMatch = raw.match(/(\d+)/);
    const variant = numMatch ? Math.max(1, parseInt(numMatch[1], 10)) : 1;
    const hasBeard = !isFem && (raw.includes('barba') || variant === 2 || variant === 4);
    const palette = HAIR_PALETTES[(variant - 1) % HAIR_PALETTES.length] || HAIR_PALETTES[0];

    let style = isFem ? 'fem_ponytail' : 'male_spiky';
    if (isFem) {
      if (variant % 3 === 2) style = 'fem_bob';
      else if (variant % 3 === 0) style = 'fem_long';
    } else {
      if (variant % 3 === 2) style = 'male_fade';
      else if (variant % 3 === 0) style = 'male_bangs';
    }
    return { style, hasBeard, palette, isFem };
  }

  class ChibiFighterRenderer {
    constructor(options = {}) {
      this.gridSize = Number(options.gridSize || SPRITE_SIZE);
      const scaleRatio = this.gridSize / SPRITE_SIZE;
      this.anchorX = Number(options.anchorX || Math.round(ANCHOR_X * scaleRatio));
      this.anchorY = Number(options.anchorY || Math.round(ANCHOR_Y * scaleRatio));
      this.bodyCanvas = null;
      this.bodyCtx = null;
      this.outlineCanvas = null;
      this.outlineCtx = null;
      this._ensureOffscreenBuffers();
    }

    _ensureOffscreenBuffers() {
      if (typeof document === 'undefined') return false;
      if (!this.bodyCanvas) {
        this.bodyCanvas = document.createElement('canvas');
        this.bodyCanvas.width = this.gridSize;
        this.bodyCanvas.height = this.gridSize;
        this.bodyCtx = this.bodyCanvas.getContext('2d', { willReadFrequently: true });
        if (this.bodyCtx) this.bodyCtx.imageSmoothingEnabled = false;
      }
      if (!this.outlineCanvas) {
        this.outlineCanvas = document.createElement('canvas');
        this.outlineCanvas.width = this.gridSize;
        this.outlineCanvas.height = this.gridSize;
        this.outlineCtx = this.outlineCanvas.getContext('2d', { willReadFrequently: true });
        if (this.outlineCtx) this.outlineCtx.imageSmoothingEnabled = false;
      }
      return Boolean(this.bodyCtx && this.outlineCtx);
    }

    static loadSpriteSheet(url, meta = {}) {
      const cleanUrl = typeof url === 'string' ? url.trim() : '';
      if (!cleanUrl) return Promise.resolve(null);
      if (spriteSheetCache.has(cleanUrl)) {
        const cached = spriteSheetCache.get(cleanUrl);
        if (cached.loaded) return Promise.resolve(cached);
        if (cached.promise) return cached.promise;
      }
      if (typeof Image === 'undefined') return Promise.resolve(null);

      const entry = {
        url: cleanUrl,
        image: new Image(),
        loaded: false,
        failed: false,
        meta: { ...DEFAULT_SPRITE_META, ...meta },
        promise: null
      };
      entry.promise = new Promise((resolve) => {
        entry.image.onload = () => {
          entry.loaded = entry.image.naturalWidth > 0 && entry.image.naturalHeight > 0;
          resolve(entry.loaded ? entry : null);
        };
        entry.image.onerror = () => {
          entry.failed = true;
          resolve(null);
        };
      });
      entry.image.crossOrigin = 'anonymous';
      entry.image.src = cleanUrl;
      spriteSheetCache.set(cleanUrl, entry);
      return entry.promise;
    }

    resolveState(cfg = {}) {
      const rawState = String(cfg.state || '').toUpperCase().trim();
      if (['IDLE', 'PUNCH', 'KICK', 'SPECIAL', 'HIT', 'KO'].includes(rawState)) {
        return rawState;
      }
      const pose = String(cfg.pose || 'idle').toLowerCase();
      if (pose === 'ko') return 'KO';
      if (cfg.isHurt) return 'HIT';
      if (pose === 'special' || pose === 'flying_knee' || pose === 'spinning_elbow') return 'SPECIAL';
      if (pose === 'kick' || pose === 'high_kick' || pose === 'teep' || pose === 'knee') return 'KICK';
      if (pose === 'jab' || pose === 'cross' || pose === 'elbow') return 'PUNCH';
      return 'IDLE';
    }

    _drawFloorAndAura(ctx, cfg, tired, scale = 3.2) {
      const isDashing = Boolean(cfg.isDashing);
      const isBoss = Boolean(cfg.isShadowBoss);
      const safeScale = Math.max(0.75, Number(scale || 3.2));
      const floorDrop = Math.max(0, Number(cfg.groundOffset || 0)) / safeScale;
      const shadowShrink = Math.max(0.55, 1 - floorDrop / 68);
      const ovalW = Math.max(14, Math.round((isBoss ? 30 : 26) * shadowShrink));
      const halfW = Math.round(ovalW / 2);
      const baseShadow = isDashing
        ? 'rgba(56, 189, 248, 0.44)'
        : (isBoss ? 'rgba(20, 4, 8, 0.62)' : 'rgba(5, 8, 16, 0.52)');
      const midShadow = isDashing
        ? 'rgba(56, 189, 248, 0.28)'
        : (isBoss ? 'rgba(127, 29, 29, 0.34)' : 'rgba(5, 8, 16, 0.32)');

      // Sombra elíptica pixelada escalonada sempre ancorada no chão do ringue
      pxRect(ctx, -halfW + 4, floorDrop - 2, Math.max(6, ovalW - 8), 1, midShadow);
      pxRect(ctx, -halfW, floorDrop - 1, ovalW, 2, baseShadow);
      pxRect(ctx, -halfW + 3, floorDrop + 1, Math.max(8, ovalW - 6), 1, midShadow);

      if (isBoss) {
        const pulse = Math.round(Math.sin(Number(cfg.animT || 0) * 8) * 2);
        pxRect(ctx, -halfW - 1, floorDrop - 1, 2, 1, '#991b1b');
        pxRect(ctx, halfW - 1, floorDrop - 1, 2, 1, '#991b1b');
        pxRect(ctx, -10 + pulse, floorDrop - 3, 2, 2, 'rgba(239, 68, 68, 0.45)');
      }

      if (cfg.emRitmoTreino) {
        const sparkShift = Math.round(Math.sin(Number(cfg.animT || 0) * 10) * 2);
        pxRect(ctx, -13, -4 - Math.abs(sparkShift), 2, 2, '#f5b800');
        pxRect(ctx, 12, -6 + sparkShift, 2, 2, '#f97316');
        pxRect(ctx, -9, -10 + Math.abs(sparkShift), 1, 1, '#fde047');
      }
      if (tired && !cfg.isHurt) {
        pxRect(ctx, -8, floorDrop, 16, 1, 'rgba(56, 189, 248, 0.22)');
      }
    }

    _applyPixelOutlineAndHurt(isHurt, isShadowBoss = false) {
      const w = this.gridSize;
      const h = this.gridSize;
      const src = this.bodyCtx.getImageData(0, 0, w, h);
      const dst = this.outlineCtx.createImageData(w, h);
      const s = src.data;
      const d = dst.data;
      const fallbackOutline = parseHexRgb(OUTLINE_HEX);
      const rimCutoffY = Math.round(h * 0.56);

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const a = s[i + 3];
          if (a >= 128) {
            let r = s[i];
            let g = s[i + 1];
            let b = s[i + 2];

            // Efeito rim light sutil nos contornos superiores para volume 16-bit
            const emptyAbove = y === 0 || s[((y - 1) * w + x) * 4 + 3] < 128;
            if (!isHurt && emptyAbove && y < rimCutoffY) {
              if (isShadowBoss) {
                r = Math.min(255, Math.round(r * 0.72 + 239 * 0.28));
                g = Math.min(255, Math.round(g * 0.72 + 68 * 0.28));
                b = Math.min(255, Math.round(b * 0.72 + 68 * 0.28));
              } else {
                r = Math.min(255, Math.round(r + (255 - r) * 0.22));
                g = Math.min(255, Math.round(g + (255 - g) * 0.22));
                b = Math.min(255, Math.round(b + (255 - b) * 0.24));
              }
            }

            if (isHurt) {
              d[i] = Math.min(255, Math.round(r * 0.35 + 255 * 0.65));
              d[i + 1] = Math.min(255, Math.round(g * 0.35 + 255 * 0.65));
              d[i + 2] = Math.min(255, Math.round(b * 0.35 + 255 * 0.65));
              d[i + 3] = 255;
            } else {
              d[i] = r;
              d[i + 1] = g;
              d[i + 2] = b;
              d[i + 3] = 255;
            }
            continue;
          }

          // Contorno seletivo colorido (sel-out): escurece o matiz do pixel vizinho
          let neighborIdx = -1;
          if (y > 0 && s[((y - 1) * w + x) * 4 + 3] >= 128) neighborIdx = ((y - 1) * w + x) * 4;
          else if (x > 0 && s[(y * w + (x - 1)) * 4 + 3] >= 128) neighborIdx = (y * w + (x - 1)) * 4;
          else if (x < w - 1 && s[(y * w + (x + 1)) * 4 + 3] >= 128) neighborIdx = (y * w + (x + 1)) * 4;
          else if (y < h - 1 && s[((y + 1) * w + x) * 4 + 3] >= 128) neighborIdx = ((y + 1) * w + x) * 4;

          if (neighborIdx >= 0) {
            const nr = s[neighborIdx];
            const ng = s[neighborIdx + 1];
            const nb = s[neighborIdx + 2];
            if (isShadowBoss) {
              d[i] = Math.max(8, Math.round(nr * 0.24 + 18));
              d[i + 1] = Math.max(4, Math.round(ng * 0.16 + 4));
              d[i + 2] = Math.max(8, Math.round(nb * 0.20 + 8));
            } else {
              d[i] = Math.max(fallbackOutline.r, Math.round(nr * 0.30 + 6));
              d[i + 1] = Math.max(fallbackOutline.g, Math.round(ng * 0.28 + 6));
              d[i + 2] = Math.max(fallbackOutline.b, Math.round(nb * 0.32 + 10));
            }
            d[i + 3] = 255;
          }
        }
      }
      this.outlineCtx.putImageData(dst, 0, 0);
    }

    _drawChibiParts(bctx, cfg, state, animT) {
      const pose = String(cfg.pose || 'idle').toLowerCase();
      const attackPhase = cfg.attackPhase || 'active';
      const isBoss = Boolean(cfg.isShadowBoss);
      const skinSet = resolveSkinSet(cfg.tomPele);
      const gloveTones = buildFourTone(cfg.luvaCor || (isBoss ? '#991b1b' : '#e62429'));
      const shortPalette = SHORT_STYLES[cfg.shortEstilo] || (isBoss ? SHORT_STYLES.preto_ouro : SHORT_STYLES.padrao);
      const shortTones = buildFourTone(shortPalette.base || cfg.luvaCor || '#e62429');
      const prajiedTones = buildFourTone(cfg.prajiedCor || (isBoss ? '#dc2626' : '#f5b800'));
      const prajiedSec = cfg.prajiedCorSec || cfg.prajiedCor || (isBoss ? '#f5b800' : '#f5b800');
      const hasTwoTonePrajied = String(prajiedSec).toLowerCase() !== String(cfg.prajiedCor || '').toLowerCase();
      const hair = resolveHairConfig(cfg.cabelo, cfg.genero);
      const tired = Boolean(cfg.isExhausted || (cfg.hpPct !== undefined && cfg.hpPct < 0.30));

      const breathSin = Math.sin(animT * (tired ? 4.4 : 6.4));
      const bob = state === 'IDLE'
        ? Math.round(breathSin * 1.1)
        : (pose === 'walk' ? Math.round(Math.sin(animT * 14) * 1.3) : 0);

      let lean = 0;
      if (cfg.isDashing) lean = 3;
      else if (state === 'HIT' || pose === 'hit') lean = -3;
      else if (pose === 'teep' && attackPhase === 'active') lean = -3;
      else if (attackPhase === 'windup') lean = -2;
      else if (attackPhase === 'recovery') lean = 1;
      else if (pose === 'cross' || pose === 'elbow' || pose === 'spinning_elbow' || state === 'SPECIAL' || pose === 'clinch' || pose === 'flying_knee') lean = 3;
      else if (pose === 'jab') lean = 2;

      const cx = this.anchorX; // 30
      const fy = this.anchorY; // 59

      // KO: lutador atlético caído no tatame (64x64)
      if (state === 'KO' || pose === 'ko') {
        pxRect(bctx, 6, 48, 10, 9, skinSet.shadow); // cabeça caída
        pxRect(bctx, 6, 47, 10, 3, hair.palette.base);
        pxRect(bctx, 11, 51, 3, 1, OUTLINE_HEX); // olho fechado
        pxRect(bctx, 16, 49, 14, 8, skinSet.skin); // tronco estendido
        pxRect(bctx, 16, 54, 14, 3, skinSet.deepShadow);
        pxRect(bctx, 30, 48, 11, 9, shortTones.base); // short
        pxRect(bctx, 30, 48, 3, 9, shortPalette.trim);
        pxRect(bctx, 41, 50, 14, 5, skinSet.skin); // coxas & canelas
        pxRect(bctx, 47, 50, 8, 2, skinSet.light);
        pxRect(bctx, 51, 50, 3, 5, '#ffffff'); // bandagem
        pxRect(bctx, 20, 46, 6, 6, gloveTones.base);
        return;
      }

      // -----------------------------------------------------------------------
      // CAMADA 1: PERNAS ATLÉTICAS (COXAS, JOELHOS, CANELAS, BANDAGENS)
      // -----------------------------------------------------------------------
      if (pose === 'check') {
        // Shin Check: base firme atrás + perna dianteira erguida em diagonal protegendo costelas
        pxRect(bctx, cx - 9, fy - 18, 6, 10, skinSet.shadow); // coxa apoio
        pxRect(bctx, cx - 9, fy - 9, 5, 9, skinSet.shadow); // canela apoio
        pxRect(bctx, cx - 9, fy - 4, 5, 3, '#cbd5e1');
        pxRect(bctx, cx - 9, fy - 1, 7, 1, skinSet.skin);
        // Perna de bloqueio alta
        pxRect(bctx, cx + 1, fy - 24, 9, 5, skinSet.light);
        pxRect(bctx, cx + 7, fy - 24, 4, 12, skinSet.light); // canela vertical protegendo flanco
        pxRect(bctx, cx + 6, fy - 24, 2, 12, skinSet.skin);
        pxRect(bctx, cx + 7, fy - 16, 4, 3, '#ffffff');
      } else if (pose === 'kick' || pose === 'high_kick' || pose === 'teep' || pose === 'knee' || pose === 'flying_knee' || state === 'KICK') {
        // Perna de apoio pivotada no tatame
        pxRect(bctx, cx - 9, fy - 18, 6, 10, skinSet.shadow);
        pxRect(bctx, cx - 7, fy - 17, 3, 7, skinSet.skin);
        pxRect(bctx, cx - 9, fy - 9, 5, 9, skinSet.shadow);
        pxRect(bctx, cx - 9, fy - 4, 5, 3, '#cbd5e1');
        pxRect(bctx, cx - 9, fy - 1, 7, 1, skinSet.skin);

        if (pose === 'knee' || pose === 'flying_knee') {
          if (attackPhase === 'windup') {
            pxRect(bctx, cx + 1, fy - 17, 6, 8, skinSet.skin);
            pxRect(bctx, cx + 2, fy - 10, 5, 9, skinSet.shadow);
          } else {
            const liftY = pose === 'flying_knee' ? fy - 28 : fy - 24;
            pxRect(bctx, cx + 1, liftY, 12, 6, skinSet.light); // coxa subindo
            pxRect(bctx, cx + 2, liftY + 4, 10, 2, skinSet.shadow);
            pxRect(bctx, cx + 9, liftY + 1, 5, 9, skinSet.skin); // joelho & canela penetrando
            pxRect(bctx, cx + 9, liftY + 6, 5, 3, '#ffffff');
          }
        } else if (attackPhase === 'windup') {
          // Antecipação: joelho recolhido/armado no peito antes de chutar
          pxRect(bctx, cx + 1, fy - 20, 7, 6, skinSet.light);
          pxRect(bctx, cx + 4, fy - 15, 5, 7, skinSet.skin);
          pxRect(bctx, cx + 4, fy - 10, 5, 2, '#ffffff');
        } else if (attackPhase === 'recovery') {
          // Follow-through / recolhimento controlado
          pxRect(bctx, cx + 2, fy - 17, 12, 5, skinSet.skin);
          pxRect(bctx, cx + 11, fy - 16, 4, 5, '#ffffff');
        } else if (pose === 'teep') {
          // Teep frontal com extensão completa e sola do pé vertical
          pxRect(bctx, cx + 2, fy - 22, 10, 6, skinSet.light);
          pxRect(bctx, cx + 11, fy - 21, 12, 4, skinSet.skin);
          pxRect(bctx, cx + 11, fy - 21, 11, 1, skinSet.light);
          pxRect(bctx, cx + 19, fy - 21, 4, 4, '#ffffff');
          pxRect(bctx, cx + 23, fy - 23, 3, 7, skinSet.light); // sola do pé empurrando
        } else {
          // Tae Tad (Chute Circular Médio ou Alto)
          const kickY = pose === 'high_kick' ? fy - 30 : fy - 20;
          const kickW = pose === 'high_kick' ? 20 : 21;
          pxRect(bctx, cx + 1, kickY, 10, 6, skinSet.skin); // coxa
          pxRect(bctx, cx + 9, kickY, kickW - 8, 5, skinSet.light); // canela cortante
          pxRect(bctx, cx + 9, kickY + 4, kickW - 8, 1, skinSet.shadow);
          pxRect(bctx, cx + kickW - 2, kickY, 4, 5, '#ffffff'); // bandagem
          pxRect(bctx, cx + kickW + 1, kickY + 1, 4, 4, skinSet.light); // peito do pé
        }
      } else {
        // Base assimétrica atlética de Muay Thai (joelhos e canelas bem definidos)
        const lift = state === 'IDLE' && breathSin > 0.25 ? 1 : 0;
        const stride = pose === 'walk' ? Math.round(Math.sin(animT * 14) * 3) : 0;

        // Perna traseira firme com coxa e canela separadas
        const backX = cx - 11 - stride;
        pxRect(bctx, backX, fy - 18, 6, 9, skinSet.shadow); // coxa traseira
        pxRect(bctx, backX + 2, fy - 17, 3, 6, skinSet.skin);
        pxRect(bctx, backX - 1, fy - 10, 5, 2, skinSet.deepShadow); // vinco do joelho
        pxRect(bctx, backX, fy - 9, 5, 9, skinSet.shadow); // canela traseira
        pxRect(bctx, backX + 2, fy - 9, 2, 5, skinSet.skin);
        pxRect(bctx, backX, fy - 4, 5, 3, '#cbd5e1'); // bandagem tornozelo
        pxRect(bctx, backX, fy - 1, 7, 1, skinSet.skin); // pé

        // Perna dianteira avançada em diagonal com brilho na canela
        const frontX = cx + 4 + stride;
        pxRect(bctx, frontX - 1, fy - 18 - lift, 6, 9, skinSet.skin); // coxa dianteira
        pxRect(bctx, frontX + 1, fy - 17 - lift, 3, 7, skinSet.light);
        pxRect(bctx, frontX + 1, fy - 10 - lift, 4, 2, skinSet.light); // rótula/joelho
        pxRect(bctx, frontX + 1, fy - 9 - lift, 5, 9 - lift, skinSet.skin); // canela
        pxRect(bctx, frontX + 3, fy - 9 - lift, 2, 6, skinSet.light); // fio da canela
        pxRect(bctx, frontX + 1, fy - 4 - lift, 5, 3, '#ffffff'); // bandagem tornozelo frontal
        pxRect(bctx, frontX + 1, fy - 1 - lift, 7, 1, skinSet.light); // pé dianteiro
      }

      // -----------------------------------------------------------------------
      // CAMADA 2: CALÇÃO MUAY THAI COM FENDA LATERAL + CINTURÃO
      // -----------------------------------------------------------------------
      const shortX = cx - 10 + Math.round(lean * 0.45);
      const shortY = fy - 24 + bob;
      pxRect(bctx, shortX, shortY, 20, 6, shortTones.base);
      pxRect(bctx, shortX - 1, shortY + 5, 9, 4, shortTones.shadow); // barra perna esquerda
      pxRect(bctx, shortX + 11, shortY + 5, 10, 4, shortTones.base); // barra perna direita (fenda)
      pxRect(bctx, shortX + 13, shortY + 5, 7, 3, shortTones.light);
      pxRect(bctx, shortX, shortY + 2, 4, 6, shortTones.deepShadow);
      pxRect(bctx, shortX + 1, shortY, 18, 3, shortPalette.trim); // cós largo tradicional
      if (shortPalette.stripe) {
        pxRect(bctx, shortX + 1, shortY + 3, 3, 5, shortPalette.stripe);
        pxRect(bctx, shortX + 16, shortY + 3, 3, 5, shortPalette.stripe);
      }
      if (cfg.isBeltHolder) {
        pxRect(bctx, shortX + 1, shortY - 1, 18, 3, '#f5b800');
        pxRect(bctx, shortX + 8, shortY - 1, 5, 4, '#e62429');
        pxRect(bctx, shortX + 9, shortY, 3, 2, '#ffffff');
      }

      // -----------------------------------------------------------------------
      // CAMADA 3: TRONCO ATLÉTICO EM "V" + PESCOÇO + PRAJIED NO BÍCEPS
      // -----------------------------------------------------------------------
      const torsoY = fy - 40 + bob; // y = 19..35 (16px de altura atlética)
      const shoulderHalf = isBoss ? 9 : 8;
      const torsoLeft = cx - shoulderHalf + lean;
      const shoulderW = shoulderHalf * 2;

      // Trapézio & ombros largos afunilando para cintura atlética
      pxRect(bctx, torsoLeft + 2, torsoY, shoulderW - 4, 3, skinSet.skin); // trapézios
      pxRect(bctx, torsoLeft, torsoY + 2, shoulderW, 7, skinSet.skin); // linha larga de peito/ombros
      pxRect(bctx, torsoLeft + 2, torsoY + 9, shoulderW - 4, 7, skinSet.skin); // abdômen mais estreito (silhueta em V)
      pxRect(bctx, torsoLeft, torsoY + 2, 4, 8, skinSet.shadow); // sombra dorsal esquerda
      pxRect(bctx, torsoLeft + 2, torsoY + 9, 3, 7, skinSet.deepShadow); // sombra oblíquo
      pxRect(bctx, torsoLeft + shoulderW - 7, torsoY + 3, 6, 5, skinSet.light); // volume peitoral frontal
      pxRect(bctx, torsoLeft + 6, torsoY + 8, 6, 1, skinSet.shadow); // linha inferior peitoral
      pxRect(bctx, torsoLeft + 7, torsoY + 11, 5, 1, skinSet.shadow); // definição abdominal 1
      pxRect(bctx, torsoLeft + 7, torsoY + 13, 5, 1, skinSet.deepShadow); // definição abdominal 2

      if (hair.isFem) {
        pxRect(bctx, torsoLeft + 1, torsoY + 3, shoulderW - 2, 5, '#1e293b');
        pxRect(bctx, torsoLeft + 2, torsoY + 3, shoulderW - 4, 1, '#475569');
      }

      // Pescoço firme sob o maxilar
      pxRect(bctx, cx - 2 + lean, torsoY - 3, 6, 4, skinSet.shadow);
      pxRect(bctx, cx + lean, torsoY - 3, 3, 3, skinSet.skin);

      // Braço traseiro + Prajied firme no bíceps com pontas caindo junto ao corpo
      const armX = torsoLeft - 2;
      const armY = torsoY + 2;
      pxRect(bctx, armX, armY, 5, 9, skinSet.shadow);
      pxRect(bctx, armX + 1, armY + 1, 2, 5, skinSet.skin);
      pxRect(bctx, armX, armY + 2, 5, 3, prajiedTones.base);
      pxRect(bctx, armX, armY + 2, 1, 3, prajiedTones.deepShadow);
      if (hasTwoTonePrajied) {
        pxRect(bctx, armX + 1, armY + 3, 4, 1, prajiedSec);
      } else {
        pxRect(bctx, armX + 2, armY + 2, 3, 1, prajiedTones.light);
      }
      const tailShift = Math.round(Math.sin(animT * 7) * 0.6);
      pxRect(bctx, armX - 1, armY + 5 + tailShift, 2, 3, prajiedTones.base);
      pxRect(bctx, armX - 1, armY + 7 + tailShift, 1, isBoss ? 4 : 2, hasTwoTonePrajied ? prajiedSec : prajiedTones.light);

      // -----------------------------------------------------------------------
      // CAMADA 4: CABEÇA ATLÉTICA SÉRIA (16-BIT ~1:5.4) + MESTRE SOMBRA IMPONENTE
      // -----------------------------------------------------------------------
      const headX = cx - 4 + lean;
      const headY = torsoY - 13; // 11px de altura (y = 6..17)
      pxRect(bctx, headX + 1, headY, 8, 1, skinSet.skin);
      pxRect(bctx, headX, headY + 1, 10, 8, skinSet.skin);
      pxRect(bctx, headX + 1, headY + 9, 8, 2, skinSet.skin);
      pxRect(bctx, headX + 3, headY + 11, 5, 1, skinSet.deepShadow); // maxilar definido
      pxRect(bctx, headX, headY + 2, 2, 7, skinSet.shadow); // sombra lateral do rosto
      pxRect(bctx, headX + 1, headY + 9, 3, 2, skinSet.deepShadow);
      pxRect(bctx, headX + 6, headY + 2, 3, 3, skinSet.light); // maçã do rosto / testa
      pxRect(bctx, headX - 1, headY + 4, 2, 3, skinSet.shadow); // orelha

      if (isBoss) {
        // Sombra dramática na metade superior do rosto do Mestre Sombra
        pxRect(bctx, headX, headY + 2, 10, 4, skinSet.deepShadow);
      }

      // Expressão séria de combate: sobrancelhas inclinadas para baixo e olhos estreitos
      const eyeY = headY + 5;
      if (state === 'HIT' || cfg.isHurt) {
        pxRect(bctx, headX + 3, eyeY, 2, 1, OUTLINE_HEX);
        pxRect(bctx, headX + 4, eyeY + 1, 2, 1, OUTLINE_HEX);
        pxRect(bctx, headX + 7, eyeY, 2, 1, OUTLINE_HEX);
        pxRect(bctx, headX + 6, eyeY + 1, 2, 1, OUTLINE_HEX);
        pxRect(bctx, headX + 5, eyeY + 4, 3, 2, '#991b1b');
      } else {
        const isFierce = state === 'PUNCH' || state === 'KICK' || state === 'SPECIAL';
        // Sobrancelhas em V focado em direção ao nariz
        pxRect(bctx, headX + 2, eyeY - 2, 2, 1, OUTLINE_HEX);
        pxRect(bctx, headX + 4, eyeY - 1, 1, 1, OUTLINE_HEX);
        pxRect(bctx, headX + 6, eyeY - 1, 1, 1, OUTLINE_HEX);
        pxRect(bctx, headX + 7, eyeY - 2, 3, 1, OUTLINE_HEX);

        if (isBoss) {
          // Olhos estreitos brilhando em carmesim/ouro para Mestre Sombra
          pxRect(bctx, headX + 3, eyeY, 2, 1, '#dc2626');
          pxRect(bctx, headX + 4, eyeY, 1, 1, '#fde047');
          pxRect(bctx, headX + 7, eyeY, 3, 1, '#dc2626');
          pxRect(bctx, headX + 8, eyeY, 1, 1, '#fde047');
        } else {
          // Olhos estreitos focados (sem estilo infantil)
          pxRect(bctx, headX + 3, eyeY, 2, 2, '#ffffff');
          pxRect(bctx, headX + 4, eyeY, 1, 2, '#0f172a');
          pxRect(bctx, headX + 7, eyeY, 3, 2, '#ffffff');
          pxRect(bctx, headX + 8, eyeY, 2, 2, '#0f172a');
        }
        // Sombra do nariz e boca séria (ou grito no golpe)
        pxRect(bctx, headX + 6, eyeY + 2, 1, 1, skinSet.shadow);
        pxRect(bctx, headX + 5, eyeY + 4, isFierce ? 3 : 2, isFierce ? 2 : 1, isFierce ? '#7f1d1d' : skinSet.deepShadow);
      }

      if (hair.hasBeard || isBoss) {
        pxRect(bctx, headX + 3, headY + 9, 6, 2, hair.palette.base);
        pxRect(bctx, headX + 4, headY + 10, 4, 1, hair.palette.deepShadow);
      }

      // Cabelo 16-bit com mechas e destaque de topo
      pxRect(bctx, headX, headY - 2, 10, 3, hair.palette.base);
      pxRect(bctx, headX - 1, headY - 1, 2, 5, hair.palette.shadow);
      pxRect(bctx, headX + 2, headY - 2, 6, 1, hair.palette.light);
      if (hair.style === 'male_spiky') {
        pxRect(bctx, headX + 1, headY - 4, 3, 2, hair.palette.base);
        pxRect(bctx, headX + 5, headY - 4, 3, 2, hair.palette.light);
        pxRect(bctx, headX + 8, headY - 3, 2, 2, hair.palette.base);
      } else if (hair.style === 'male_fade') {
        pxRect(bctx, headX + 2, headY - 3, 6, 2, hair.palette.light);
      } else if (hair.style === 'male_bangs') {
        pxRect(bctx, headX + 1, headY - 3, 8, 2, hair.palette.base);
        pxRect(bctx, headX + 8, headY + 1, 2, 3, hair.palette.shadow);
      } else if (hair.style === 'fem_ponytail') {
        const ponyBob = Math.round(Math.sin(animT * 7.5) * 1);
        pxRect(bctx, headX - 4, headY + ponyBob, 3, 8, hair.palette.base);
        pxRect(bctx, headX - 5, headY + 2 + ponyBob, 2, 5, hair.palette.light);
        pxRect(bctx, headX - 1, headY + 1, 2, 2, prajiedTones.base);
      } else if (hair.style === 'fem_bob') {
        pxRect(bctx, headX - 1, headY + 1, 2, 9, hair.palette.base);
        pxRect(bctx, headX + 9, headY + 1, 2, 5, hair.palette.shadow);
      } else if (hair.style === 'fem_long') {
        const wave = Math.round(Math.sin(animT * 6) * 1);
        pxRect(bctx, headX - 3, headY + 1, 3, 12, hair.palette.base);
        pxRect(bctx, headX - 4, headY + 6 + wave, 2, 7, hair.palette.shadow);
      }

      // Headband ou Mongkol tradicional com pontas flutuando
      if (cfg.showMongkon || isBoss) {
        const mongY = headY + 1;
        const mBase = isBoss ? '#991b1b' : prajiedTones.base;
        const mAccent = isBoss ? '#f5b800' : prajiedSec;
        pxRect(bctx, headX - 1, mongY, 12, 2, mBase);
        pxRect(bctx, headX + 1, mongY, 8, 1, '#f5b800');
        pxRect(bctx, headX + 4, mongY + 1, 2, 1, mAccent);
        pxRect(bctx, headX + 8, mongY + 1, 2, 1, mAccent);
        const mFloat = Math.round(Math.sin(animT * 7) * 1);
        pxRect(bctx, headX - 5, mongY - 1 + mFloat, 4, 2, mBase);
        pxRect(bctx, headX - 7, mongY + mFloat, 3, 2, mAccent);
        if (isBoss) {
          pxRect(bctx, headX - 9, mongY + 1 + mFloat, 2, 2, '#f5b800');
        }
      } else {
        pxRect(bctx, headX, headY + 1, 10, 1, prajiedTones.base);
      }

      // -----------------------------------------------------------------------
      // CAMADA 5: BRAÇOS, LUVAS DE MUAY THAI & GOLPES COM ANTECIPAÇÃO/PESO
      // -----------------------------------------------------------------------
      const guardDrop = tired ? 3 : 0;
      const gColor = cfg.isParryGlow ? buildFourTone('#38bdf8') : gloveTones;
      const gY = torsoY + guardDrop;

      if (pose === 'guard' || pose === 'check') {
        // Guarda fechada protegendo têmpora e costelas
        pxRect(bctx, cx + 4, gY + 1, 4, 7, skinSet.skin);
        pxRect(bctx, cx + 5, gY + 1, 3, 2, '#ffffff');
        pxRect(bctx, cx + 5, gY - 5, 6, 7, gColor.base);
        pxRect(bctx, cx + 6, gY - 5, 4, 2, gColor.light);
        pxRect(bctx, cx + 5, gY + 1, 6, 1, gColor.deepShadow);
        pxRect(bctx, cx + 7, gY - 2, 2, 2, '#ffffff');
      } else if (pose === 'clinch') {
        // Mãos travando a nuca + cotovelos fechados
        pxRect(bctx, cx + 4 + lean, torsoY + 1, 12, 4, skinSet.skin);
        pxRect(bctx, cx + 14 + lean, torsoY - 2, 6, 6, '#f97316');
        pxRect(bctx, cx + 15 + lean, torsoY - 2, 4, 2, '#fde047');
      } else if (pose === 'guard_break') {
        // Guarda estourada abrindo os dois braços
        pxRect(bctx, cx - 14, torsoY + 2, 6, 4, skinSet.shadow);
        pxRect(bctx, cx + 7, torsoY + 2, 6, 4, skinSet.skin);
        pxRect(bctx, cx - 18, torsoY, 6, 6, gColor.base);
        pxRect(bctx, cx + 12, torsoY, 6, 6, gColor.base);
      } else if (pose === 'jab' || pose === 'cross' || pose === 'elbow' || pose === 'spinning_elbow' || state === 'PUNCH') {
        const isHeavy = pose === 'cross' || pose === 'spinning_elbow';
        if (attackPhase === 'windup') {
          // Antecipação: punho recolhido atrás no quadril/queixo antes de disparar
          pxRect(bctx, cx + 5, gY - 3, 5, 5, gColor.shadow);
          pxRect(bctx, cx - 7, torsoY + 3, 7, 4, skinSet.shadow);
          pxRect(bctx, cx - 5, torsoY + 1, 6, 6, gColor.base);
          pxRect(bctx, cx - 4, torsoY + 1, 4, 2, gColor.light);
        } else if (attackPhase === 'recovery') {
          // Follow-through: recolhendo punho para guarda
          pxRect(bctx, cx + 3, torsoY + 2, 8, 4, skinSet.skin);
          pxRect(bctx, cx + 10, torsoY, 6, 6, gColor.base);
          pxRect(bctx, cx + 11, torsoY, 4, 2, gColor.light);
        } else if (pose === 'elbow' || pose === 'spinning_elbow') {
          pxRect(bctx, cx + 2 + lean, torsoY - 1, 12, 4, skinSet.skin);
          pxRect(bctx, cx + 12 + lean, torsoY - 2, 4, 4, pose === 'spinning_elbow' ? '#c084fc' : '#ffffff');
          pxRect(bctx, cx + 3 + lean, torsoY - 5, 6, 5, gColor.base);
        } else {
          const reach = isHeavy ? 17 : 14;
          // Mão oposta colada no queixo defendendo contra-ataque
          pxRect(bctx, cx + 2 + lean, gY - 3, 5, 5, gColor.shadow);
          pxRect(bctx, cx + 3 + lean, gY - 3, 3, 2, gColor.base);
          // Braço estendido com faixa no punho e luva pesada
          pxRect(bctx, cx + 3 + lean, torsoY + 2, reach, 4, skinSet.skin);
          pxRect(bctx, cx + 4 + lean, torsoY + 2, reach - 2, 1, skinSet.light);
          pxRect(bctx, cx + lean + reach, torsoY + 2, 3, 4, '#ffffff');
          pxRect(bctx, cx + 2 + lean + reach, torsoY, 8, 6, gColor.base);
          pxRect(bctx, cx + 3 + lean + reach, torsoY, 6, 2, gColor.light);
          pxRect(bctx, cx + 2 + lean + reach, torsoY + 5, 8, 1, gColor.deepShadow);
          pxRect(bctx, cx + 5 + lean + reach, torsoY + 2, 3, 2, '#ffffff');
        }
      } else if (state === 'SPECIAL' || pose === 'special' || pose === 'flying_knee') {
        if (attackPhase === 'windup') {
          pxRect(bctx, cx - 8, torsoY + 1, 8, 4, skinSet.shadow);
          pxRect(bctx, cx - 10, torsoY - 1, 8, 7, '#f5b800');
        } else {
          pxRect(bctx, cx + 4 + lean, torsoY + 1, 15, 4, skinSet.skin);
          pxRect(bctx, cx + 16 + lean, torsoY + 1, 3, 4, '#ffffff');
          pxRect(bctx, cx + 18 + lean, torsoY - 2, 8, 8, isBoss ? '#ef4444' : '#f5b800');
          pxRect(bctx, cx + 20 + lean, torsoY, 4, 4, '#ffffff');
        }
      } else {
        // IDLE / WALK / KICK: guarda alta assimétrica em 2 planos
        const glovePulse = state === 'IDLE' ? Math.round(Math.sin(animT * 6.4 + 1) * 0.8) : 0;
        // Plano traseiro (mão de trás protegendo maxilar direito e costelas)
        pxRect(bctx, cx + 2 + lean, torsoY + 2 + glovePulse, 4, 6, skinSet.shadow);
        pxRect(bctx, cx + 2 + lean, gY - 4 + glovePulse, 6, 6, gColor.shadow);
        pxRect(bctx, cx + 3 + lean, gY - 4 + glovePulse, 4, 2, gColor.base);
        // Separador de profundidade entre luva traseira e dianteira
        pxRect(bctx, cx + 7 + lean, gY - 3 + glovePulse, 1, 6, OUTLINE_HEX);
        // Plano dianteiro (mão da frente mais adiantada medindo alcance)
        pxRect(bctx, cx + 6 + lean, torsoY + 3 - glovePulse, 5, 6, skinSet.skin);
        pxRect(bctx, cx + 9 + lean, torsoY + 3 - glovePulse, 3, 2, '#ffffff');
        pxRect(bctx, cx + 10 + lean, gY - 2 - glovePulse, 6, 6, gColor.base);
        pxRect(bctx, cx + 9 + lean, gY - 1 - glovePulse, 8, 4, gColor.base);
        pxRect(bctx, cx + 10 + lean, gY - 2 - glovePulse, 5, 2, gColor.light);
        pxRect(bctx, cx + 10 + lean, gY + 3 - glovePulse, 6, 1, gColor.deepShadow);
        pxRect(bctx, cx + 13 + lean, gY - 1 - glovePulse, 2, 1, '#ffffff');
      }
    }

    _drawPostEffects(ctx, cfg, state, animT) {
      const pose = String(cfg.pose || 'idle').toLowerCase();
      const attackPhase = cfg.attackPhase || 'active';

      // Aviso de telegrafo (!) em IA difícil
      if (cfg.telegraphWarning) {
        pxRect(ctx, -3, -62, 6, 7, '#f5b800');
        pxRect(ctx, -1, -61, 2, 3, '#e62429');
        pxRect(ctx, -1, -57, 2, 1, '#e62429');
      }

      // Aura sombria discreta nos ombros do Mestre Sombra
      if (cfg.isShadowBoss && state !== 'KO') {
        const f = Math.round(Math.sin(animT * 9) * 2);
        pxRect(ctx, -14, -39 + f, 2, 3, 'rgba(220, 38, 38, 0.55)');
        pxRect(ctx, 13, -43 - f, 2, 2, 'rgba(245, 184, 0, 0.55)');
      }

      // Chamas pixeladas animadas no SPECIAL
      if (state === 'SPECIAL' && attackPhase !== 'windup') {
        const flicker = Math.round(Math.sin(animT * 26));
        const flameCore = cfg.isShadowBoss ? '#dc2626' : '#f97316';
        pxRect(ctx, 18, -36 + flicker, 14, 10, 'rgba(230, 36, 41, 0.55)');
        pxRect(ctx, 21, -35 - flicker, 10, 7, flameCore);
        pxRect(ctx, 24, -33, 6, 4, '#f5b800');
        pxRect(ctx, 26, -32 + flicker, 3, 2, '#ffffff');
      }

      // Rastro pixelado de impacto para PUNCH / KICK no frame ativo
      if (state === 'PUNCH' && attackPhase === 'active') {
        pxRect(ctx, 24, -35, 7, 2, '#ffffff');
        pxRect(ctx, 26, -31, 5, 1, '#f5b800');
      }
      if (state === 'KICK' && attackPhase === 'active') {
        const arcY = pose === 'high_kick' ? -33 : -22;
        pxRect(ctx, 20, arcY, 8, 2, '#f5b800');
        pxRect(ctx, 24, arcY - 2, 5, 2, '#ffffff');
      }

      // Gotículas de suor quando cansado
      if (cfg.isExhausted || (cfg.hpPct !== undefined && cfg.hpPct < 0.30)) {
        const drop = Math.floor((animT * 18) % 7);
        pxRect(ctx, -7, -50 + drop, 2, 3, '#38bdf8');
      }

      // Estrelas girando quando atordoado / guarda quebrada / KO
      if (cfg.isStunned || pose === 'guard_break' || state === 'KO') {
        const sx = Math.round(Math.sin(animT * 16) * 7);
        pxRect(ctx, sx - 1, -56, 2, 2, '#f5b800');
        pxRect(ctx, -sx - 1, -55, 2, 2, '#ffffff');
      }
    }

    _drawSpriteSheetFrame(ctx, cfg, state, animT) {
      const sheetUrl = cfg.spriteSheetUrl;
      if (!sheetUrl) return false;
      let entry = spriteSheetCache.get(sheetUrl);
      if (!entry) {
        ChibiFighterRenderer.loadSpriteSheet(sheetUrl, cfg.spriteSheetMeta);
        return false;
      }
      if (!entry.loaded) return false;

      const meta = entry.meta || DEFAULT_SPRITE_META;
      const fw = Number(meta.frameWidth || 48);
      const fh = Number(meta.frameHeight || 48);
      const row = Number((meta.stateRows && meta.stateRows[state]) ?? 0);
      const cols = Math.max(1, Number(meta.framesPerRow || 4));
      const frameIdx = state === 'PUNCH' || state === 'KICK'
        ? (cfg.attackPhase === 'windup' ? 0 : (cfg.attackPhase === 'recovery' ? Math.min(2, cols - 1) : Math.min(1, cols - 1)))
        : (Math.floor(animT * 8) % cols);

      ctx.drawImage(
        entry.image,
        frameIdx * fw,
        row * fh,
        fw,
        fh,
        -this.anchorX,
        -this.anchorY,
        this.gridSize,
        this.gridSize
      );
      return true;
    }

    render(ctx, cfg = {}) {
      if (!ctx) return;
      const {
        x = 0,
        y = 0,
        scale = 3.2,
        animT = 0
      } = cfg;
      const facing = Number(cfg.facing ?? cfg.dir ?? 1) < 0 ? -1 : 1;
      const state = this.resolveState(cfg);
      const tired = Boolean(cfg.isExhausted || (cfg.hpPct !== undefined && cfg.hpPct < 0.30));
      const unitScale = GRID_SIZE / this.gridSize;
      const drawScale = scale * unitScale;

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.translate(Math.round(x), Math.round(y));
      ctx.scale(facing * drawScale, drawScale);

      this._drawFloorAndAura(ctx, cfg, tired, drawScale);

      const drewSheet = this._drawSpriteSheetFrame(ctx, cfg, state, animT);
      if (!drewSheet && this._ensureOffscreenBuffers()) {
        this.bodyCtx.clearRect(0, 0, this.gridSize, this.gridSize);
        this.outlineCtx.clearRect(0, 0, this.gridSize, this.gridSize);
        this._drawChibiParts(this.bodyCtx, cfg, state, animT);
        this._applyPixelOutlineAndHurt(Boolean(cfg.isHurt || state === 'HIT'), Boolean(cfg.isShadowBoss));
        ctx.drawImage(this.outlineCanvas, -this.anchorX, -this.anchorY);
      }

      this._drawPostEffects(ctx, cfg, state, animT);
      ctx.restore();
    }
  }

  const defaultChibiRenderer = new ChibiFighterRenderer();

  function drawPixelFighter(ctx, cfg = {}) {
    return defaultChibiRenderer.render(ctx, cfg);
  }

  window.ArenaSprites = {
    SKIN_COLORS,
    SHORT_STYLES,
    ChibiFighterRenderer,
    drawPixelFighter
  };
})();
