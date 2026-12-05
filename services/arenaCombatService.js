const crypto = require('crypto');
const pool = require('../db/connection');
const rpgEvaluationService = require('./rpgEvaluationService');

const ARENA_URL = '/arena-muay-thai/';
const CACHE_TTL_MS = 15000;
const MATCH_SESSION_TTL_MS = 20 * 60 * 1000;

const DEFAULT_ARENA_CONFIG = {
    arena_ativo: true,
    limite_diario_lutas: 10,
    boss_ativo: true,
    boss_nome: 'Mestre Sombra — Desafio da Semana',
    boss_nivel: 15
};

const ARCHETYPE_SPECIALS = {
    tanque_de_pressao: {
        id: 'flying_knee',
        nome: 'Joelhada Voadora',
        descricao: 'Salta e dispara uma joelhada explosiva com alto poder de quebra de guarda.',
        cor: '#ef4444'
    },
    velocista_francoatirador: {
        id: 'blitz_combo',
        nome: 'Sequência Relâmpago',
        descricao: 'Rajada veloz de Jab + Direto + High Kick em fração de segundo.',
        cor: '#22c55e'
    },
    explosao_pura: {
        id: 'blitz_combo',
        nome: 'Sequência Relâmpago',
        descricao: 'Rajada veloz de Jab + Direto + High Kick em fração de segundo.',
        cor: '#fb7185'
    },
    estrategista_cirurgico: {
        id: 'spinning_elbow',
        nome: 'Cotovelada Giratória',
        descricao: 'Gira o quadril e corta a guarda rival com +15% de chance crítica.',
        cor: '#a855f7'
    },
    contra_atacante_fantasma: {
        id: 'spinning_elbow',
        nome: 'Cotovelada Giratória',
        descricao: 'Gira o quadril e corta a guarda rival com +15% de chance crítica.',
        cor: '#38bdf8'
    },
    controlador_de_clinch: {
        id: 'clinch_sweep',
        nome: 'Clinch + Queda',
        descricao: 'Trava a nuca, aplica joelhada pesada e derruba o oponente (atordoa).',
        cor: '#f97316'
    },
    default: {
        id: 'tiger_strike',
        nome: 'Golpe do Tigre',
        descricao: 'Avanço poderoso do Muay Thai clássico com impacto de campeão.',
        cor: '#ffe34d'
    }
};

const NOVICE_PILLARS = {
    inteligencia: 1,
    destreza: 1,
    agilidade: 1,
    forca: 1,
    vitalidade: 1
};

const PILLAR_TIPS = {
    inteligencia: 'Foque em leitura de jogo, controle de distância e contra-ataques nos treinos para elevar Inteligência (INT).',
    destreza: 'Trabalhe precisão, postura e bloqueios limpos com o professor para elevar Destreza (DES) e ganhar mais bloqueios perfeitos.',
    agilidade: 'Pratique deslocamento, tempo de reação e combinações rápidas no aparador para aumentar Agilidade (AGI).',
    forca: 'Invista em potência de golpes e isometria no saco de pancadas para subir Força (FOR) e quebrar a guarda rival.',
    vitalidade: 'Aumente seu fôlego nos rounds intensos e condicionamento para elevar Vitalidade (VIT) e ter mais HP na Arena.'
};

function toBoolFlag(value, fallback) {
    if (value === undefined || value === null) return Boolean(fallback);
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    const str = String(value).trim().toLowerCase();
    if (['0', 'false', 'nao', 'não', 'off', 'no'].includes(str)) return false;
    if (['1', 'true', 'sim', 'on', 'yes'].includes(str)) return true;
    return Boolean(value);
}

function clampPillar(val, fallback = 1) {
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(0, Math.min(20, Number(num.toFixed(2))));
}

function getBahiaDateIso(referenceDate = new Date()) {
    const dt = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bahia',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(dt);
}

function sanitizeBossName(rawName, fallback = DEFAULT_ARENA_CONFIG.boss_nome) {
    const cleaned = String(rawName || '')
        .replace(/[\r\n\t]+/g, ' ')
        .trim()
        .slice(0, 60);
    return cleaned.length >= 3 ? cleaned : fallback;
}

function normalizeArenaConfig(payload = {}, current = DEFAULT_ARENA_CONFIG) {
    const base = current && typeof current === 'object' ? current : DEFAULT_ARENA_CONFIG;
    const arenaAtivo = toBoolFlag(payload.arena_ativo, base.arena_ativo);
    const parsedLimit = parseInt(payload.limite_diario_lutas ?? base.limite_diario_lutas ?? 10, 10);
    const limiteDiarioLutas = Number.isInteger(parsedLimit)
        ? Math.max(1, Math.min(50, parsedLimit))
        : DEFAULT_ARENA_CONFIG.limite_diario_lutas;
    const bossAtivo = toBoolFlag(payload.boss_ativo, base.boss_ativo ?? DEFAULT_ARENA_CONFIG.boss_ativo);
    const bossNome = sanitizeBossName(
        payload.boss_nome !== undefined ? payload.boss_nome : (base.boss_nome || DEFAULT_ARENA_CONFIG.boss_nome),
        DEFAULT_ARENA_CONFIG.boss_nome
    );
    const parsedBossNivel = parseInt(payload.boss_nivel ?? base.boss_nivel ?? DEFAULT_ARENA_CONFIG.boss_nivel, 10);
    const bossNivel = Number.isInteger(parsedBossNivel)
        ? Math.max(10, Math.min(20, parsedBossNivel))
        : DEFAULT_ARENA_CONFIG.boss_nivel;

    return {
        arena_ativo: arenaAtivo,
        limite_diario_lutas: limiteDiarioLutas,
        boss_ativo: bossAtivo,
        boss_nome: bossNome,
        boss_nivel: bossNivel
    };
}

function resolveArchetypeSpecial(arquetipo) {
    const archId = String(arquetipo?.id || '').trim().toLowerCase();
    return ARCHETYPE_SPECIALS[archId] || ARCHETYPE_SPECIALS.default;
}

/**
 * Converte a última avaliação RPG normalizada, graduação, presença e tarefas desafio em atributos reais (~30% base + bônus de evolução).
 */
function mapRpgToFighterStats(rpgNormalized = null, options = {}) {
    const isEvaluated = Boolean(rpgNormalized && rpgNormalized.is_rpg && rpgNormalized.pilares);
    const rawPilares = isEvaluated ? rpgNormalized.pilares : NOVICE_PILLARS;
    const emRitmoTreino = Boolean(options?.emRitmoTreino);
    const graduacaoOrdem = Math.max(0, Math.min(12, parseInt(options?.graduacaoOrdem || 0, 10) || 0));
    const checkins30d = Math.max(0, parseInt(options?.checkins30d || 0, 10) || 0);
    const missoesConcluidas = Math.max(0, parseInt(options?.missoesConcluidas || 0, 10) || 0);

    const pilares = {
        inteligencia: clampPillar(rawPilares.inteligencia, NOVICE_PILLARS.inteligencia),
        destreza: clampPillar(rawPilares.destreza, NOVICE_PILLARS.destreza),
        agilidade: clampPillar(rawPilares.agilidade, NOVICE_PILLARS.agilidade),
        forca: clampPillar(rawPilares.forca, NOVICE_PILLARS.forca),
        vitalidade: clampPillar(rawPilares.vitalidade, NOVICE_PILLARS.vitalidade)
    };

    const vit = pilares.vitalidade;
    const forca = pilares.forca;
    const agi = pilares.agilidade;
    const des = pilares.destreza;
    const intel = pilares.inteligencia;

    // 1. Vantagem por Graduação (Prajied): até +20 HP, +10% dano, +30ms Parry
    const gradSteps = Math.min(10, Math.max(0, graduacaoOrdem - 1));
    const gradHpBonus = gradSteps * 2;
    const gradDamageBonus = gradSteps * 0.01;
    const gradParryBonusMs = gradSteps * 3;

    // 2. Vantagem por Presença em Aula: +5% regen fôlego recente e até +12 fôlego máximo (30d)
    const staminaPresencaBonus = Math.min(12, Math.floor(checkins30d / 4) * 2);

    // 3. Vantagem por Tarefas Desafio (Missões): até +20% carga especial e +5% crítico
    const missaoSteps = Math.min(10, missoesConcluidas);
    const missaoSpecialBonus = missaoSteps * 0.02;
    const missaoCritBonus = missaoSteps * 0.005;

    const scoreTotal = isEvaluated && Number.isFinite(Number(rpgNormalized.score_total))
        ? Number(rpgNormalized.score_total)
        : Number((vit + forca + agi + des + intel).toFixed(2));

    const rankInfo = rpgEvaluationService.classifyRpgRank(scoreTotal);
    const arquetipo = isEvaluated && rpgNormalized.arquetipo
        ? rpgNormalized.arquetipo
        : rpgEvaluationService.computeFighterArchetype(pilares, scoreTotal);
    const especialAssinatura = resolveArchetypeSpecial(arquetipo);
    const baseStaminaRegen = 18 + vit * 0.45;
    const staminaRegen = Number((emRitmoTreino ? baseStaminaRegen * 1.05 : baseStaminaRegen).toFixed(2));

    return {
        avaliado_pelo_professor: isEvaluated,
        pilares,
        score_total: scoreTotal,
        rank: isEvaluated && (rpgNormalized.rank_combate || rpgNormalized.rank)
            ? (rpgNormalized.rank_combate || rpgNormalized.rank)
            : rankInfo.codigo,
        rank_titulo: isEvaluated && rpgNormalized.rank_titulo ? rpgNormalized.rank_titulo : rankInfo.titulo,
        arquetipo,
        especial_assinatura: especialAssinatura,
        em_ritmo_treino: emRitmoTreino,
        bonus_ritmo_label: emRitmoTreino ? '🔥 Em Ritmo de Treino (+5% Fôlego)' : null,
        bonus_evolucao: {
            graduacao: {
                ordem: graduacaoOrdem,
                hp_bonus: gradHpBonus,
                dano_bonus_pct: Math.round(gradDamageBonus * 100),
                parry_bonus_ms: gradParryBonusMs
            },
            presenca: {
                em_ritmo_treino: emRitmoTreino,
                checkins_30d: checkins30d,
                regen_bonus_pct: emRitmoTreino ? 5 : 0,
                stamina_bonus: staminaPresencaBonus
            },
            missoes: {
                concluidas: missoesConcluidas,
                especial_bonus_pct: Math.round(missaoSpecialBonus * 100),
                crit_bonus_pct: Number((missaoCritBonus * 100).toFixed(1))
            }
        },
        combat_stats: {
            maxHp: Math.round(100 + vit * 1.75 + gradHpBonus),
            maxStamina: Math.round(100 + vit * 1.5 + staminaPresencaBonus),
            staminaRegen,
            damageMult: Number((1.0 + forca * 0.015 + gradDamageBonus).toFixed(3)),
            guardBreakMult: Number((1.0 + forca * 0.02 + gradDamageBonus * 0.5).toFixed(3)),
            moveSpeedMult: Number((1.0 + agi * 0.015).toFixed(3)),
            cooldownScale: Number((1.0 - agi * 0.011).toFixed(3)),
            critChance: Number((0.05 + des * 0.0075 + missaoCritBonus).toFixed(4)),
            parryWindowMs: Math.round(110 + des * 4.5 + gradParryBonusMs),
            counterBonus: Number((0.10 + intel * 0.0125).toFixed(4)),
            specialChargeMult: Number((1.0 + intel * 0.015 + missaoSpecialBonus).toFixed(3)),
            telegraphBonusMs: Math.round(40 + intel * 6)
        }
    };
}

/**
 * Calcula o poder efetivo de um lutador considerando avaliação RPG e graduação.
 */
function computeFighterPower(profile = null) {
    const gradBonus = Math.max(0, Math.min(10, Number(profile?.prajied_ordem || 1) - 1));
    if (!profile || !profile.avaliado_pelo_professor) {
        return Math.round(5 + gradBonus * 1.5);
    }
    const p = profile.pilares || {};
    const pillarsSum = Number(p.forca || 1) + Number(p.agilidade || 1) + Number(p.destreza || 1) + Number(p.vitalidade || 1) + Number(p.inteligencia || 1);
    const scoreTotal = Number(profile.score_total) > 0 ? Number(profile.score_total) : pillarsSum;
    return Math.round(Math.max(5, Math.min(120, scoreTotal + gradBonus * 2)));
}

/**
 * Calcula pontuação justa no Ranking ponderada pela avaliação RPG e nível relativo do oponente.
 */
function calculateMatchRankingPoints(playerProfile, opponentProfile, venceu, options = {}) {
    const oponenteTipo = options?.oponenteTipo || 'aluno';
    const poder_jogador = computeFighterPower(playerProfile);
    const poder_oponente = computeFighterPower(opponentProfile);

    if (oponenteTipo !== 'aluno') {
        return {
            pontos_desafiante: 0,
            pontos_oponente: 0,
            categoria: 'treino',
            motivo: 'Partida contra IA/Boss não pontua no ranking PvP.',
            poder_jogador,
            poder_oponente
        };
    }

    const playerEval = Boolean(playerProfile?.avaliado_pelo_professor);
    const oppEval = Boolean(opponentProfile?.avaliado_pelo_professor);

    if (venceu === true) {
        let pts;
        let categoria;
        let motivo;

        if (!oppEval) {
            if (playerEval) {
                pts = 4;
                categoria = 'oponente_sem_avaliacao';
                motivo = 'Oponente sem avaliação RPG — pontuação reduzida (+4 pts). Desafie atletas avaliados para subir mais rápido!';
            } else {
                pts = 8;
                categoria = 'novato_vs_novato';
                motivo = 'Vitória entre atletas sem avaliação RPG (+8 pts). Faça sua avaliação RPG para disputar mais pontos!';
            }
        } else {
            const diff = poder_oponente - poder_jogador;
            pts = Math.round(Math.max(6, Math.min(30, 16 + diff * 0.25)));
            if (!playerEval) {
                pts = Math.min(30, Math.max(24, pts));
            }
            if (diff <= -8) {
                categoria = 'oponente_mais_fraco';
                motivo = `Vitória contra oponente de nível menor — pontuação ajustada (+${pts} pts).`;
            } else if (diff < 8) {
                categoria = 'equilibrado';
                motivo = `Vitória em duelo equilibrado (+${pts} pts).`;
            } else if (diff < 25) {
                categoria = 'oponente_mais_forte';
                motivo = `Grande vitória contra oponente mais forte! (+${pts} pts)`;
            } else {
                categoria = 'zebra_epica';
                motivo = `Vitória épica contra adversário muito mais forte! (+${pts} pts)`;
            }
        }

        return {
            pontos_desafiante: pts,
            pontos_oponente: 0,
            categoria,
            motivo,
            poder_jogador,
            poder_oponente
        };
    }

    const reverseDiff = poder_jogador - poder_oponente;
    const ghostPts = !playerEval
        ? (oppEval ? 2 : 4)
        : Math.round(Math.max(3, Math.min(15, (16 + reverseDiff * 0.25) * 0.5)));

    return {
        pontos_desafiante: 0,
        pontos_oponente: ghostPts,
        categoria: 'derrota',
        motivo: 'Derrota não retira pontos! Evolua no tatame e peça revanche.',
        poder_jogador,
        poder_oponente
    };
}

/**
 * Deriva comportamento da IA "Lutador Fantasma" com base nos pilares e arquétipo reais do colega.
 */
function deriveAiProfile(fighterProfile = {}) {
    const pilares = fighterProfile.pilares || NOVICE_PILLARS;
    const archId = String(fighterProfile.arquetipo?.id || '').toLowerCase();

    const forcaNorm = clampPillar(pilares.forca) / 20;
    const agiNorm = clampPillar(pilares.agilidade) / 20;
    const desNorm = clampPillar(pilares.destreza) / 20;
    const vitNorm = clampPillar(pilares.vitalidade) / 20;
    const intNorm = clampPillar(pilares.inteligencia) / 20;

    let aggression = 0.45 + (forcaNorm * 0.22) + (agiNorm * 0.14) - (intNorm * 0.08);
    let guardRate = 0.22 + (desNorm * 0.20) + (vitNorm * 0.14);
    let parryRate = 0.06 + (desNorm * 0.12) + (intNorm * 0.10);
    let kickBias = 0.32 + (forcaNorm * 0.14) + (vitNorm * 0.08);
    let kneeBias = 0.20 + (forcaNorm * 0.14);
    let specialRate = 0.35 + (intNorm * 0.25);
    let reactionMs = Math.round(370 - (agiNorm * 95) - (intNorm * 65));
    let estiloLabel = 'Equilibrado do Tatame';

    if (archId.includes('tanque') || archId.includes('forca+vitalidade')) {
        aggression += 0.12;
        guardRate += 0.10;
        kneeBias += 0.15;
        estiloLabel = 'Pressão e Clinch Pesado';
    } else if (archId.includes('estrategista') || archId.includes('destreza+inteligencia')) {
        guardRate += 0.12;
        parryRate += 0.10;
        aggression -= 0.06;
        estiloLabel = 'Contra-Ataque Tático';
    } else if (archId.includes('sniper') || archId.includes('agilidade+destreza')) {
        aggression += 0.06;
        kickBias += 0.08;
        reactionMs -= 25;
        estiloLabel = 'Velocidade e Precisão';
    } else if (archId.includes('relampago') || archId.includes('agilidade')) {
        aggression += 0.10;
        reactionMs -= 30;
        estiloLabel = 'Ritmo Acelerado';
    }

    const clamp01 = (v, min = 0.05, max = 0.92) => Number(Math.max(min, Math.min(max, v)).toFixed(3));

    return {
        estilo_label: estiloLabel,
        aggression: clamp01(aggression, 0.25, 0.88),
        guardRate: clamp01(guardRate, 0.15, 0.72),
        parryRate: clamp01(parryRate, 0.04, 0.42),
        kickBias: clamp01(kickBias, 0.20, 0.65),
        kneeBias: clamp01(kneeBias, 0.12, 0.55),
        specialRate: clamp01(specialRate, 0.25, 0.90),
        reactionMs: Math.max(140, Math.min(440, Math.round(reactionMs)))
    };
}

/**
 * Gera dica construtiva pós-luta conectada aos pilares reais avaliados pelo professor.
 */
function generateTrainingTip(playerProfile = {}, opponentProfile = {}, won = false) {
    const pPilares = playerProfile.pilares || NOVICE_PILLARS;
    const oPilares = opponentProfile.pilares || NOVICE_PILLARS;

    if (!playerProfile.avaliado_pelo_professor) {
        return 'Você lutou com a ficha inicial de Novato (1/20 em cada atributo). Peça ao seu professor uma Avaliação RPG no tatame para desbloquear sua força, agilidade e precisão reais!';
    }

    const pillarNames = {
        inteligencia: 'Inteligência (INT)',
        destreza: 'Destreza (DES)',
        agilidade: 'Agilidade (AGI)',
        forca: 'Força (FOR)',
        vitalidade: 'Vitalidade (VIT)'
    };

    let worstDiff = -Infinity;
    let worstKey = null;
    let lowestKey = 'vitalidade';
    let lowestVal = Infinity;

    for (const key of Object.keys(pillarNames)) {
        const pv = clampPillar(pPilares[key]);
        const ov = clampPillar(oPilares[key]);
        const diff = ov - pv;
        if (diff > worstDiff) {
            worstDiff = diff;
            worstKey = key;
        }
        if (pv < lowestVal) {
            lowestVal = pv;
            lowestKey = key;
        }
    }

    if (!won && worstKey && worstDiff >= 1.5) {
        return `Seu adversário teve vantagem em ${pillarNames[worstKey]} (${clampPillar(oPilares[worstKey]).toFixed(1)} vs ${clampPillar(pPilares[worstKey]).toFixed(1)}). ${PILLAR_TIPS[worstKey]}`;
    }

    if (won) {
        return `Boa vitória usando técnica e leitura! Para evoluir ainda mais na próxima avaliação do professor: ${PILLAR_TIPS[lowestKey]}`;
    }

    return PILLAR_TIPS[lowestKey];
}

function resolveWikiRecommendation(playerProfile = {}, opponentProfile = {}, won = false) {
    if (!playerProfile.avaliado_pelo_professor) {
        return {
            pilar: 'evolucao',
            secao: 'evolucao',
            titulo: 'Ver Guia da Arena: Como Jogar, Combos e Evoluir seu Lutador',
            foco: 'Evolução & Combos da Arena',
            url: '/arena-muay-thai/guia.html#evolucao'
        };
    }

    const pPilares = playerProfile.pilares || NOVICE_PILLARS;
    const oPilares = opponentProfile.pilares || NOVICE_PILLARS;
    const focusMap = {
        inteligencia: { titulo: 'Guia da Arena: Teep, Counter Hit & Leitura Tática', foco: 'Inteligência (INT)', secao: 'combos' },
        destreza: { titulo: 'Guia da Arena: Parry Perfeito & Check de Canela', foco: 'Destreza (DES)', secao: 'combos' },
        agilidade: { titulo: 'Guia da Arena: Combos (J-J-K) & Esquiva Rápida', foco: 'Agilidade (AGI)', secao: 'combos' },
        forca: { titulo: 'Guia da Arena: Chute Alto, Cotovelada & Mini-Clinch', foco: 'Força (FOR)', secao: 'combos' },
        vitalidade: { titulo: 'Guia da Arena: Fôlego, Check-ins & Missões', foco: 'Vitalidade (VIT)', secao: 'evolucao' }
    };

    let targetKey = 'destreza';
    let worstGap = -Infinity;
    let lowestVal = Infinity;

    for (const key of Object.keys(focusMap)) {
        const pv = clampPillar(pPilares[key]);
        const ov = clampPillar(oPilares[key]);
        if (!won && (ov - pv) > worstGap) {
            worstGap = ov - pv;
            targetKey = key;
        } else if (won && pv < lowestVal) {
            lowestVal = pv;
            targetKey = key;
        }
    }

    const picked = focusMap[targetKey] || focusMap.destreza;
    return {
        pilar: targetKey,
        secao: picked.secao,
        titulo: picked.titulo,
        foco: picked.foco,
        url: `/arena-muay-thai/guia.html#${picked.secao}`
    };
}

const resolveArenaGuideRecommendation = resolveWikiRecommendation;

/**
 * Valida telemetria e placar enviados ao finalizar uma partida na Arena.
 */
function validateMatchResultPayload(payload = {}, pendingSession = null) {
    if (!pendingSession) {
        return { valid: false, error: 'Sessão de combate inválida, expirada ou já encerrada.' };
    }

    const token = typeof payload.match_token === 'string' ? payload.match_token.trim() : '';
    if (!token || token !== pendingSession.match_token) {
        return { valid: false, error: 'Token de combate inválido.' };
    }

    const roundsVencidos = parseInt(payload.rounds_vencidos, 10);
    const roundsPerdidos = parseInt(payload.rounds_perdidos, 10);
    if (!Number.isInteger(roundsVencidos) || !Number.isInteger(roundsPerdidos)) {
        return { valid: false, error: 'Placar de rounds inválido.' };
    }
    if (roundsVencidos < 0 || roundsVencidos > 2 || roundsPerdidos < 0 || roundsPerdidos > 2) {
        return { valid: false, error: 'Quantidade de rounds fora do limite permitido (0 a 2).' };
    }
    if ((roundsVencidos === 2 && roundsPerdidos === 2) || (roundsVencidos < 2 && roundsPerdidos < 2)) {
        return { valid: false, error: 'A luta deve encerrar quando um lutador vencer 2 rounds.' };
    }

    const duracao = parseInt(payload.duracao_segundos, 10);
    if (!Number.isInteger(duracao) || duracao < 4 || duracao > 600) {
        return { valid: false, error: 'Duração da partida fora dos limites válidos (4s a 600s).' };
    }

    const sanitizeInt = (v, max) => {
        const n = parseInt(v ?? 0, 10);
        if (!Number.isInteger(n) || n < 0) return 0;
        return Math.min(max, n);
    };

    const parries = sanitizeInt(payload.parries, 80);
    const criticos = sanitizeInt(payload.criticos, 120);
    const especiaisUsados = sanitizeInt(payload.especiais_usados, 20);
    const danoCausado = sanitizeInt(payload.dano_causado, 900);

    const vencedorLado = roundsVencidos === 2 ? 'desafiante' : 'oponente';

    return {
        valid: true,
        data: {
            vencedor_lado: vencedorLado,
            venceu: vencedorLado === 'desafiante',
            rounds_desafiante: roundsVencidos,
            rounds_oponente: roundsPerdidos,
            duracao_segundos: duracao,
            parries,
            criticos,
            especiais_usados: especiaisUsados,
            dano_causado: danoCausado
        }
    };
}

class ArenaCombatService {
    constructor() {
        this.tablesEnsured = false;
        this.cache = null;
        this.cacheAt = 0;
        this.pendingMatches = new Map();
    }

    invalidateCache() {
        this.cache = null;
        this.cacheAt = 0;
    }

    async ensureTables() {
        if (this.tablesEnsured) return;
        await pool.query(`
            CREATE TABLE IF NOT EXISTS configuracoes_arena (
                id INT UNSIGNED PRIMARY KEY DEFAULT 1,
                arena_ativo TINYINT(1) NOT NULL DEFAULT 1,
                limite_diario_lutas INT UNSIGNED NOT NULL DEFAULT 10,
                boss_ativo TINYINT(1) NOT NULL DEFAULT 1,
                boss_nome VARCHAR(80) NOT NULL DEFAULT 'Mestre Sombra — Desafio da Semana',
                boss_nivel TINYINT UNSIGNED NOT NULL DEFAULT 15,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS arena_preferencias_aluno (
                aluno_id BIGINT UNSIGNED PRIMARY KEY,
                aceitar_desafios TINYINT(1) NOT NULL DEFAULT 1,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS arena_partidas (
                id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                desafiante_id BIGINT UNSIGNED NOT NULL,
                oponente_id BIGINT UNSIGNED NULL,
                oponente_tipo ENUM('aluno', 'sparring_ia', 'boss_semanal') NOT NULL DEFAULT 'aluno',
                vencedor_lado ENUM('desafiante', 'oponente') NOT NULL,
                rounds_desafiante TINYINT UNSIGNED NOT NULL,
                rounds_oponente TINYINT UNSIGNED NOT NULL,
                duracao_segundos SMALLINT UNSIGNED NOT NULL DEFAULT 0,
                parries SMALLINT UNSIGNED NOT NULL DEFAULT 0,
                criticos SMALLINT UNSIGNED NOT NULL DEFAULT 0,
                especiais_usados SMALLINT UNSIGNED NOT NULL DEFAULT 0,
                dano_causado INT UNSIGNED NOT NULL DEFAULT 0,
                pontos_desafiante SMALLINT NULL DEFAULT NULL,
                pontos_oponente SMALLINT NULL DEFAULT NULL,
                desafio_revanche_visto TINYINT(1) NOT NULL DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_arena_desafiante_data (desafiante_id, created_at),
                INDEX idx_arena_oponente_revanche (oponente_id, desafio_revanche_visto, created_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        try {
            const [cols] = await pool.query(`
                SELECT COLUMN_NAME
                FROM INFORMATION_SCHEMA.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = 'configuracoes_arena'
            `);
            const existingCols = new Set(cols.map(c => c.COLUMN_NAME));
            if (!existingCols.has('boss_ativo')) {
                await pool.query('ALTER TABLE configuracoes_arena ADD COLUMN boss_ativo TINYINT(1) NOT NULL DEFAULT 1 AFTER limite_diario_lutas');
            }
            if (!existingCols.has('boss_nome')) {
                await pool.query("ALTER TABLE configuracoes_arena ADD COLUMN boss_nome VARCHAR(80) NOT NULL DEFAULT 'Mestre Sombra — Desafio da Semana' AFTER boss_ativo");
            }
            if (!existingCols.has('boss_nivel')) {
                await pool.query('ALTER TABLE configuracoes_arena ADD COLUMN boss_nivel TINYINT UNSIGNED NOT NULL DEFAULT 15 AFTER boss_nome');
            }
            const [partidaCols] = await pool.query(`
                SELECT COLUMN_NAME
                FROM INFORMATION_SCHEMA.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = 'arena_partidas'
            `);
            const existingPartidaCols = new Set(partidaCols.map(c => c.COLUMN_NAME));
            if (!existingPartidaCols.has('pontos_desafiante')) {
                await pool.query('ALTER TABLE arena_partidas ADD COLUMN pontos_desafiante SMALLINT NULL DEFAULT NULL AFTER dano_causado');
            }
            if (!existingPartidaCols.has('pontos_oponente')) {
                await pool.query('ALTER TABLE arena_partidas ADD COLUMN pontos_oponente SMALLINT NULL DEFAULT NULL AFTER pontos_desafiante');
            }
            const [enumRows] = await pool.query(`
                SELECT COLUMN_TYPE
                FROM INFORMATION_SCHEMA.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = 'arena_partidas'
                  AND COLUMN_NAME = 'oponente_tipo'
                LIMIT 1
            `);
            const enumType = String(enumRows[0]?.COLUMN_TYPE || '').toLowerCase();
            if (enumType && !enumType.includes('boss_semanal')) {
                await pool.query("ALTER TABLE arena_partidas MODIFY COLUMN oponente_tipo ENUM('aluno', 'sparring_ia', 'boss_semanal') NOT NULL DEFAULT 'aluno'");
            }
        } catch (migErr) {
            console.warn('[ArenaCombat] Aviso ao verificar colunas evolutivas:', migErr.message);
        }
        this.tablesEnsured = true;
    }

    async getConfig() {
        if (this.cache && (Date.now() - this.cacheAt) < CACHE_TTL_MS) {
            return { ...this.cache };
        }
        try {
            await this.ensureTables();
            const [rows] = await pool.query(
                'SELECT arena_ativo, limite_diario_lutas, boss_ativo, boss_nome, boss_nivel FROM configuracoes_arena WHERE id = 1 LIMIT 1'
            );
            const normalized = rows.length > 0
                ? normalizeArenaConfig(rows[0], DEFAULT_ARENA_CONFIG)
                : { ...DEFAULT_ARENA_CONFIG };
            this.cache = normalized;
            this.cacheAt = Date.now();
            return { ...normalized };
        } catch (err) {
            console.warn('[ArenaCombat] Aviso ao ler configuração (usando padrão):', err.message);
            return { ...DEFAULT_ARENA_CONFIG };
        }
    }

    async saveConfig(payload = {}) {
        const current = await this.getConfig();
        const normalized = normalizeArenaConfig(payload, current);
        await this.ensureTables();
        await pool.query(
            `INSERT INTO configuracoes_arena (id, arena_ativo, limite_diario_lutas, boss_ativo, boss_nome, boss_nivel)
             VALUES (1, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                arena_ativo = VALUES(arena_ativo),
                limite_diario_lutas = VALUES(limite_diario_lutas),
                boss_ativo = VALUES(boss_ativo),
                boss_nome = VALUES(boss_nome),
                boss_nivel = VALUES(boss_nivel)`,
            [
                normalized.arena_ativo ? 1 : 0,
                normalized.limite_diario_lutas,
                normalized.boss_ativo ? 1 : 0,
                normalized.boss_nome,
                normalized.boss_nivel
            ]
        );
        this.cache = normalized;
        this.cacheAt = Date.now();
        return { ...normalized };
    }

    async getAdminStats() {
        try {
            await this.ensureTables();
            const hojeIso = getBahiaDateIso();
            const [rows] = await pool.query(
                `SELECT
                    COUNT(*) AS total_lutas,
                    SUM(CASE WHEN DATE(CONVERT_TZ(created_at, '+00:00', '-03:00')) = ? THEN 1 ELSE 0 END) AS lutas_hoje
                 FROM arena_partidas`,
                [hojeIso]
            );
            return {
                total_lutas: Number(rows[0]?.total_lutas || 0),
                lutas_hoje: Number(rows[0]?.lutas_hoje || 0)
            };
        } catch {
            return { total_lutas: 0, lutas_hoje: 0 };
        }
    }

    async countTodayMatches(alunoId) {
        const aid = parseInt(alunoId, 10);
        if (!Number.isInteger(aid) || aid <= 0) return 0;
        try {
            await this.ensureTables();
            const hojeIso = getBahiaDateIso();
            const [rows] = await pool.query(
                `SELECT COUNT(*) AS total
                 FROM arena_partidas
                 WHERE desafiante_id = ?
                   AND DATE(CONVERT_TZ(created_at, '+00:00', '-03:00')) = ?`,
                [aid, hojeIso]
            );
            return Number(rows[0]?.total || 0);
        } catch {
            return 0;
        }
    }

    _pruneExpiredMatches() {
        const now = Date.now();
        for (const [token, session] of this.pendingMatches.entries()) {
            if (!session || (now - session.createdAtMs) > MATCH_SESSION_TTL_MS) {
                this.pendingMatches.delete(token);
            }
        }
    }

    createMatchSession({ desafianteId, oponenteId = null, oponenteTipo = 'aluno', playerProfile, opponentProfile }) {
        this._pruneExpiredMatches();
        const matchToken = crypto.randomBytes(24).toString('hex');
        const allowedType = oponenteTipo === 'sparring_ia'
            ? 'sparring_ia'
            : (oponenteTipo === 'boss_semanal' ? 'boss_semanal' : 'aluno');
        const session = {
            match_token: matchToken,
            desafiante_id: Number(desafianteId),
            oponente_id: oponenteId ? Number(oponenteId) : null,
            oponente_tipo: allowedType,
            player_profile: playerProfile || null,
            opponent_profile: opponentProfile || null,
            createdAtMs: Date.now()
        };
        this.pendingMatches.set(matchToken, session);
        return session;
    }

    consumeMatchSession(token, desafianteId) {
        this._pruneExpiredMatches();
        const cleanToken = typeof token === 'string' ? token.trim() : '';
        if (!cleanToken) return null;
        const session = this.pendingMatches.get(cleanToken);
        if (!session) return null;
        if (Number(session.desafiante_id) !== Number(desafianteId)) {
            return null;
        }
        this.pendingMatches.delete(cleanToken);
        return session;
    }

    resetForTests() {
        this.invalidateCache();
        this.pendingMatches.clear();
    }
}

const arenaCombatService = new ArenaCombatService();

module.exports = {
    ARENA_URL,
    DEFAULT_ARENA_CONFIG,
    NOVICE_PILLARS,
    normalizeArenaConfig,
    resolveArchetypeSpecial,
    mapRpgToFighterStats,
    computeFighterPower,
    calculateMatchRankingPoints,
    deriveAiProfile,
    generateTrainingTip,
    resolveWikiRecommendation,
    resolveArenaGuideRecommendation,
    validateMatchResultPayload,
    getBahiaDateIso,
    ArenaCombatService,
    arenaCombatService
};
