const crypto = require('crypto');
const pool = require('../db/connection');
const {
    computeFighterPower,
    mapRpgToFighterStats,
    deriveAiProfile
} = require('./arenaCombatService');

const TOWER_SESSION_TTL_MS = 25 * 60 * 1000;

const MASTERY_TITLES = [
    {
        id: 'muralha_aco',
        nome: 'Muralha de Aço',
        descricao: 'Acumule 15 Parries perfeitos na Arena',
        campo: 'total_parries',
        meta: 15,
        cor: '#38bdf8'
    },
    {
        id: 'canela_ferro',
        nome: 'Canela de Ferro',
        descricao: 'Execute 12 Checks de Canela em chutes baixos',
        campo: 'total_checks',
        meta: 12,
        cor: '#fde047'
    },
    {
        id: 'olho_aguia',
        nome: 'Olho de Águia',
        descricao: 'Acerte 15 Counter Hits interrompendo golpes rivais',
        campo: 'total_counters',
        meta: 15,
        cor: '#f97316'
    },
    {
        id: 'intocavel',
        nome: 'Intocável',
        descricao: 'Vença 3 rounds com 100% de vida (Perfect)',
        campo: 'total_perfect_rounds',
        meta: 3,
        cor: '#a855f7'
    },
    {
        id: 'cacador_mestres',
        nome: 'Caçador de Mestres',
        descricao: 'Derrote o Boss Semanal do professor 2 vezes',
        campo: 'total_boss_vitorias',
        meta: 2,
        cor: '#ef4444'
    },
    {
        id: 'rei_combos',
        nome: 'Rei dos Combos',
        descricao: 'Encaixe 25 sequências de combo no ringue',
        campo: 'total_combos',
        meta: 25,
        cor: '#22c55e'
    },
    {
        id: 'imparavel',
        nome: 'Imparável',
        descricao: 'Alcance uma sequência invicta de 5 vitórias no PvP',
        campo: 'melhor_streak',
        meta: 5,
        cor: '#fb923c'
    },
    {
        id: 'conquistador_torre',
        nome: 'Conquistador da Torre',
        descricao: 'Zere todos os 5 andares da Torre do Tatame',
        campo: 'torre_melhor_andar',
        meta: 5,
        cor: '#ffe34d'
    }
];

const COSMETIC_SHORTS = [
    {
        id: 'padrao',
        nome: 'Clássico da Academia',
        descricao: 'Short padrão acompanhando a cor da sua luva.',
        corPrimaria: '#ef4444',
        corDetalhe: '#f8fafc',
        requisito: 'Disponível desde a primeira luta'
    },
    {
        id: 'tailandes',
        nome: 'Tailandês Tricolor',
        descricao: 'Listra tradicional azul, branca e vermelha de Bangkok.',
        corPrimaria: '#1d4ed8',
        corDetalhe: '#ef4444',
        requisito: 'Vencer 3 lutas PvP ou treinar 6 vezes no mês'
    },
    {
        id: 'tigre',
        nome: 'Tigre do Tatame',
        descricao: 'Laranja vibrante com listras negras de predador.',
        corPrimaria: '#f97316',
        corDetalhe: '#0f172a',
        requisito: 'Desbloquear 1 Título de Maestria ou sequência de 3 vitórias'
    },
    {
        id: 'preto_ouro',
        nome: 'Preto & Ouro Elite',
        descricao: 'Short preto de competição com faixa dourada.',
        corPrimaria: '#111827',
        corDetalhe: '#facc15',
        requisito: 'Zerar os 5 andares da Torre ou vencer o Boss Semanal'
    },
    {
        id: 'campeao_dourado',
        nome: 'Manto do Campeão',
        descricao: 'Ouro puro reservado à elite histórica do ringue.',
        corPrimaria: '#eab308',
        corDetalhe: '#b91c1c',
        requisito: 'Conquistar o Cinturão da Academia ou alcançar 3 Títulos de Maestria'
    }
];

const COSMETIC_STAGES = [
    {
        id: 'tatame',
        nome: 'Tatame PRO COMBATE',
        descricao: 'Ringue oficial noturno com cordas clássicas da academia.',
        requisito: 'Liberado para todos os atletas'
    },
    {
        id: 'lumpinee',
        nome: 'Estádio Lumpinee 8-Bit',
        descricao: 'Holofotes dourados e arena histórica de Bangkok.',
        requisito: 'Alcançar 3 vitórias PvP ou 2 andares na Torre do Tatame'
    },
    {
        id: 'templo',
        nome: 'Templo ao Pôr do Sol',
        descricao: 'Silhueta de templo tailandês sob céu dourado de desafio.',
        requisito: 'Vencer o Boss Semanal ou zerar a Torre do Tatame'
    }
];

function createEmptyCareer(alunoId = 0) {
    return {
        aluno_id: Number(alunoId || 0),
        streak_atual: 0,
        melhor_streak: 0,
        total_vitorias_pvp: 0,
        total_boss_vitorias: 0,
        total_parries: 0,
        total_checks: 0,
        total_combos: 0,
        total_counters: 0,
        total_dodges: 0,
        total_perfect_rounds: 0,
        dna_lutas: 0,
        dna_socos: 0,
        dna_chutes: 0,
        dna_joelhos: 0,
        dna_clinch: 0,
        short_equipado: 'padrao',
        ringue_equipado: 'tatame',
        titulo_arena_equipado: null,
        frase_vitoria: null,
        torre_melhor_andar: 0,
        torre_melhor_tempo_seg: 0,
        torre_ultima_data: null,
        cinturao_conquistas: 0,
        medalhas_temporada: []
    };
}

function calculateBountyBonus(opponentStreak = 0) {
    const streak = parseInt(opponentStreak || 0, 10);
    if (!Number.isInteger(streak) || streak < 3) return 0;
    return Math.min(12, Math.floor(streak * 1.5));
}

function resolveBeltTransition({
    currentChampionId = null,
    currentDefenses = 0,
    desafianteId,
    oponenteId,
    venceu,
    oponenteTipo = 'aluno'
} = {}) {
    const champId = currentChampionId ? Number(currentChampionId) : null;
    const chId = desafianteId ? Number(desafianteId) : null;
    const oppId = oponenteId ? Number(oponenteId) : null;
    const defenses = Math.max(0, parseInt(currentDefenses || 0, 10) || 0);

    if (oponenteTipo !== 'aluno' || !chId || !oppId) {
        return { changed: false, novoCampeaoId: champId, novasDefesas: defenses, evento: null };
    }

    if (!champId) {
        if (venceu) {
            return { changed: true, novoCampeaoId: chId, novasDefesas: 0, evento: 'conquistou_vago' };
        }
        return { changed: true, novoCampeaoId: oppId, novasDefesas: 0, evento: 'conquistou_vago_defensor' };
    }

    if (venceu && oppId === champId) {
        return { changed: true, novoCampeaoId: chId, novasDefesas: 0, evento: 'tomou_cinturao' };
    }

    if (!venceu && chId === champId) {
        return { changed: true, novoCampeaoId: oppId, novasDefesas: 0, evento: 'perdeu_cinturao' };
    }

    if (!venceu && oppId === champId) {
        return { changed: true, novoCampeaoId: champId, novasDefesas: defenses + 1, evento: 'defendeu_cinturao' };
    }

    if (venceu && chId === champId) {
        return { changed: true, novoCampeaoId: champId, novasDefesas: defenses + 1, evento: 'defendeu_cinturao' };
    }

    return { changed: false, novoCampeaoId: champId, novasDefesas: defenses, evento: null };
}

function applyGhostDnaToAi(baseAi = {}, careerRow = null) {
    const dnaLutas = Number(careerRow?.dna_lutas || 0);
    if (!careerRow || dnaLutas < 2) {
        return {
            ...baseAi,
            dna_ativo: false,
            dna_label: null
        };
    }

    const socos = Math.max(0, Number(careerRow.dna_socos || 0));
    const chutes = Math.max(0, Number(careerRow.dna_chutes || 0));
    const joelhos = Math.max(0, Number(careerRow.dna_joelhos || 0));
    const clinch = Math.max(0, Number(careerRow.dna_clinch || 0));
    const parries = Math.max(0, Number(careerRow.total_parries || 0));
    const totalStrikes = Math.max(1, socos + chutes + joelhos + clinch);

    const kickRatio = chutes / totalStrikes;
    const kneeRatio = (joelhos + clinch * 1.4) / totalStrikes;
    const parryPerFight = parries / Math.max(1, dnaLutas);

    const clamp = (v, min, max) => Number(Math.max(min, Math.min(max, v)).toFixed(3));
    const kickBias = clamp((baseAi.kickBias || 0.35) * 0.55 + kickRatio * 0.55, 0.18, 0.72);
    const kneeBias = clamp((baseAi.kneeBias || 0.22) * 0.55 + kneeRatio * 0.65, 0.12, 0.62);
    const parryRate = clamp((baseAi.parryRate || 0.08) + Math.min(0.18, parryPerFight * 0.045), 0.04, 0.48);
    const guardRate = clamp((baseAi.guardRate || 0.26) + (parryPerFight >= 1.2 ? 0.08 : 0), 0.15, 0.76);
    const strikesPerFight = totalStrikes / Math.max(1, dnaLutas);
    const aggression = clamp(
        (baseAi.aggression || 0.5) + (strikesPerFight >= 14 ? 0.07 : (strikesPerFight <= 6 ? -0.05 : 0)),
        0.24,
        0.90
    );

    let dnaLabel = 'Híbrido Adaptativo';
    if (parryPerFight >= 1.4) dnaLabel = 'Muralha de Parry';
    else if (kneeRatio >= 0.26) dnaLabel = 'Pressão de Clinch';
    else if (kickRatio >= 0.36) dnaLabel = 'Chutador Pesado';
    else if (socos / totalStrikes >= 0.55) dnaLabel = 'Boxeador Técnico';

    return {
        ...baseAi,
        aggression,
        guardRate,
        parryRate,
        kickBias,
        kneeBias,
        dna_ativo: true,
        dna_label: dnaLabel,
        dna_lutas: dnaLutas
    };
}

function evaluateMasteryTitles(careerRow = {}) {
    const career = careerRow || {};
    return MASTERY_TITLES.map(item => {
        const atual = Number(career[item.campo] || 0);
        return {
            id: item.id,
            nome: item.nome,
            descricao: item.descricao,
            cor: item.cor,
            atual: Math.min(item.meta, atual),
            bruto: atual,
            meta: item.meta,
            desbloqueado: atual >= item.meta
        };
    });
}

function evaluateUnlockedCosmetics(careerRow = {}, stats = {}) {
    const career = careerRow || {};
    const titles = evaluateMasteryTitles(career);
    const unlockedTitleCount = titles.filter(t => t.desbloqueado).length;
    const pvpWins = Math.max(Number(career.total_vitorias_pvp || 0), Number(stats.vitorias || 0));
    const checkins30d = Number(stats.checkins30d || 0);
    const bossWins = Number(career.total_boss_vitorias || 0);
    const bestStreak = Number(career.melhor_streak || 0);
    const bestTower = Number(career.torre_melhor_andar || 0);
    const beltConquests = Number(career.cinturao_conquistas || 0);
    const isBeltHolder = Boolean(stats.isBeltHolder);

    const shorts = COSMETIC_SHORTS.map(s => {
        let desbloqueado = false;
        if (s.id === 'padrao') desbloqueado = true;
        else if (s.id === 'tailandes') desbloqueado = pvpWins >= 3 || checkins30d >= 6;
        else if (s.id === 'tigre') desbloqueado = unlockedTitleCount >= 1 || bestStreak >= 3;
        else if (s.id === 'preto_ouro') desbloqueado = bestTower >= 5 || bossWins >= 1;
        else if (s.id === 'campeao_dourado') desbloqueado = beltConquests >= 1 || isBeltHolder || unlockedTitleCount >= 3;
        return { ...s, desbloqueado };
    });

    const ringues = COSMETIC_STAGES.map(st => {
        let desbloqueado = false;
        if (st.id === 'tatame') desbloqueado = true;
        else if (st.id === 'lumpinee') desbloqueado = pvpWins >= 3 || bestTower >= 2;
        else if (st.id === 'templo') desbloqueado = bossWins >= 1 || bestTower >= 5;
        return { ...st, desbloqueado };
    });

    return { shorts, ringues };
}

function sanitizeVictoryQuote(rawQuote) {
    if (typeof rawQuote !== 'string') return null;
    const cleaned = rawQuote
        .replace(/[\r\n\t<>]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60);
    return cleaned.length > 0 ? cleaned : null;
}

function buildTowerBotProfile(floorNumber, playerProfile = {}) {
    const targetLevel = Math.min(20, 4 + floorNumber * 3);
    const p = playerProfile?.pilares_base || playerProfile?.pilares || {};
    const playerAvg = Math.min(20, (Number(p.forca || 1) + Number(p.agilidade || 1) + Number(p.destreza || 1) + Number(p.vitalidade || 1) + Number(p.inteligencia || 1)) / 5);
    const avg = Math.max(targetLevel * 0.75, Math.min(19, (playerAvg * 0.35) + (targetLevel * 0.65)));
    const clampBot = (v) => Math.max(1, Math.min(19.5, Number(v.toFixed(1))));

    const stats = mapRpgToFighterStats({
        is_rpg: true,
        score_total: Number((avg * 5).toFixed(1)),
        pilares: {
            inteligencia: clampBot(avg),
            destreza: clampBot(avg + 0.4),
            agilidade: clampBot(avg),
            forca: clampBot(avg + 0.5),
            vitalidade: clampBot(avg + 0.8)
        }
    }, { graduacaoOrdem: Math.min(10, floorNumber + 1) });

    return {
        id: null,
        is_tower_bot: true,
        nome_completo: `Guardião do Tatame • Andar ${floorNumber}`,
        primeiro_nome: `Guardião`,
        nome_curto: `Guardião Nv.${floorNumber}`,
        prajied_nome: `Desafio Andar ${floorNumber}`,
        prajied_ordem: Math.min(10, floorNumber + 1),
        prajied_cor: floorNumber >= 5 ? '#f59e0b' : (floorNumber >= 3 ? '#ef4444' : '#38bdf8'),
        prajied_cor_sec: '#ffe34d',
        luva_id: floorNumber >= 5 ? 'gold_champion' : 'dark_elite',
        luva_cor: floorNumber >= 5 ? '#eab308' : '#f97316',
        tom_pele: floorNumber % 2 === 0 ? 'negra' : 'branca',
        genero: floorNumber === 3 ? 'F' : 'M',
        titulo_ativo: `Torre Andar ${floorNumber}`,
        short_equipado: floorNumber >= 5 ? 'campeao_dourado' : (floorNumber >= 3 ? 'tigre' : 'tailandes'),
        ...stats
    };
}

const TOWER_FLOOR_CONFIG = [
    {
        floor: 1, pillarRatio: 0.86, minPillar: 6, hpMult: 1.00, dmgMult: 0.96,
        comboRate: 0.42, dodgeRate: 0.08, parryAdd: 0.04, guardAdd: 0.06, aggAdd: 0.05,
        reactionMsCap: 270, telegraphScale: 0.85, roundsToWin: 1, tierLabel: 'Aquecimento'
    },
    {
        floor: 2, pillarRatio: 0.96, minPillar: 9, hpMult: 1.10, dmgMult: 1.04,
        comboRate: 0.56, dodgeRate: 0.14, parryAdd: 0.08, guardAdd: 0.12, aggAdd: 0.10,
        reactionMsCap: 230, telegraphScale: 0.75, roundsToWin: 1, tierLabel: 'Sparring Intenso'
    },
    {
        floor: 3, pillarRatio: 1.05, minPillar: 12, hpMult: 1.20, dmgMult: 1.10,
        comboRate: 0.68, dodgeRate: 0.20, parryAdd: 0.13, guardAdd: 0.18, aggAdd: 0.15,
        reactionMsCap: 195, telegraphScale: 0.65, roundsToWin: 1, tierLabel: 'Veterano'
    },
    {
        floor: 4, pillarRatio: 1.12, minPillar: 15, hpMult: 1.32, dmgMult: 1.16,
        comboRate: 0.80, dodgeRate: 0.26, parryAdd: 0.18, guardAdd: 0.24, aggAdd: 0.20,
        reactionMsCap: 165, telegraphScale: 0.55, roundsToWin: 1, tierLabel: 'Sub-Chefe Elite'
    },
    {
        floor: 5, pillarRatio: 1.22, minPillar: 17.5, hpMult: 1.48, dmgMult: 1.24,
        comboRate: 0.90, dodgeRate: 0.34, parryAdd: 0.24, guardAdd: 0.30, aggAdd: 0.26,
        reactionMsCap: 135, telegraphScale: 0.42, roundsToWin: 2, tierLabel: 'Chefe Final (MD3)'
    }
];

function scaleTowerFloorOpponent(baseOpponent = {}, floorNumber = 1, playerProfile = {}, baseAi = null) {
    const floorIdx = Math.max(0, Math.min(4, (parseInt(floorNumber, 10) || 1) - 1));
    const cfgFloor = TOWER_FLOOR_CONFIG[floorIdx];
    const pp = playerProfile?.pilares_base || playerProfile?.pilares || {};
    const playerAvg = Math.min(20, (
        Number(pp.forca || 1) +
        Number(pp.agilidade || 1) +
        Number(pp.destreza || 1) +
        Number(pp.vitalidade || 1) +
        Number(pp.inteligencia || 1)
    ) / 5);
    const playerMaxHp = Number(playerProfile?.combat_stats?.maxHp || 120);

    const oppPilares = baseOpponent?.pilares_base || baseOpponent?.pilares || {};
    const targetFloorPillar = Math.min(20, Math.max(cfgFloor.minPillar, playerAvg * cfgFloor.pillarRatio));
    const oppVals = ['forca', 'agilidade', 'destreza', 'vitalidade', 'inteligencia']
        .map(k => Number(oppPilares[k] || 1));
    const oppAvg = Math.max(1, oppVals.reduce((acc, v) => acc + v, 0) / 5);

    const scalePillarVal = (rawVal) => {
        const ratio = Math.max(0.85, Math.min(1.22, Number(rawVal || 1) / oppAvg));
        const scaled = Math.max(Number(rawVal || 1), targetFloorPillar * ratio);
        return Number(Math.max(1, Math.min(20, scaled)).toFixed(2));
    };

    const scaledPilares = {
        forca: scalePillarVal(oppPilares.forca),
        agilidade: scalePillarVal(oppPilares.agilidade),
        destreza: scalePillarVal(oppPilares.destreza),
        vitalidade: scalePillarVal(oppPilares.vitalidade),
        inteligencia: scalePillarVal(oppPilares.inteligencia)
    };
    const scoreTotal = Number((
        scaledPilares.forca +
        scaledPilares.agilidade +
        scaledPilares.destreza +
        scaledPilares.vitalidade +
        scaledPilares.inteligencia
    ).toFixed(2));

    const gradOrdem = Math.max(Number(baseOpponent?.prajied_ordem || 1), cfgFloor.floor * 2);
    const recomputed = mapRpgToFighterStats(
        {
            is_rpg: true,
            score_total: scoreTotal,
            pilares: scaledPilares,
            arquetipo: baseOpponent?.arquetipo
        },
        {
            graduacaoOrdem: gradOrdem,
            emRitmoTreino: Boolean(baseOpponent?.em_ritmo_treino || cfgFloor.floor >= 3),
            checkins30d: cfgFloor.floor >= 4 ? 16 : (cfgFloor.floor >= 2 ? 8 : 0),
            missoesConcluidas: cfgFloor.floor >= 4 ? 8 : (cfgFloor.floor >= 2 ? 4 : 0)
        }
    );

    const cs = { ...recomputed.combat_stats };
    cs.maxHp = Math.max(
        Math.round(cs.maxHp * cfgFloor.hpMult),
        Math.round(playerMaxHp * cfgFloor.hpMult * 0.95)
    );
    cs.damageMult = Number((cs.damageMult * cfgFloor.dmgMult).toFixed(3));
    if (cfgFloor.floor >= 4) {
        cs.staminaRegen = Number((cs.staminaRegen * (cfgFloor.floor === 5 ? 1.22 : 1.12)).toFixed(2));
        cs.cooldownScale = Number(Math.max(0.68, cs.cooldownScale * (cfgFloor.floor === 5 ? 0.88 : 0.93)).toFixed(3));
    }

    const scaledOpponent = {
        ...baseOpponent,
        prajied_ordem: gradOrdem,
        pilares_base: recomputed.pilares_base,
        pilares: recomputed.pilares,
        score_total: scoreTotal,
        rank: recomputed.rank,
        rank_titulo: recomputed.rank_titulo,
        arquetipo: recomputed.arquetipo,
        especial_assinatura: recomputed.especial_assinatura,
        combos_especiais_graduacao: recomputed.combos_especiais_graduacao,
        especiais_disponiveis: recomputed.especiais_disponiveis,
        combat_stats: cs,
        tower_tier_label: cfgFloor.tierLabel,
        rounds_to_win: cfgFloor.roundsToWin
    };

    const derivedAi = baseAi ? { ...baseAi } : deriveAiProfile(scaledOpponent);
    const clamp = (v, min, max) => Number(Math.max(min, Math.min(max, v)).toFixed(3));
    const scaledAi = {
        ...derivedAi,
        aggression: clamp((derivedAi.aggression || 0.5) + cfgFloor.aggAdd, 0.35, 0.94),
        guardRate: clamp((derivedAi.guardRate || 0.25) + cfgFloor.guardAdd, 0.20, 0.82),
        parryRate: clamp((derivedAi.parryRate || 0.08) + cfgFloor.parryAdd, 0.08, 0.52),
        specialRate: clamp((derivedAi.specialRate || 0.4) + (cfgFloor.floor * 0.08), 0.35, 0.95),
        reactionMs: Math.max(115, Math.min(cfgFloor.reactionMsCap, Math.round(derivedAi.reactionMs || cfgFloor.reactionMsCap))),
        comboRate: cfgFloor.comboRate,
        dodgeRate: cfgFloor.dodgeRate,
        telegraphScale: cfgFloor.telegraphScale,
        enrageEnabled: cfgFloor.floor >= 5,
        towerTierLabel: cfgFloor.tierLabel
    };

    return {
        opponent: scaledOpponent,
        ai_profile: scaledAi,
        rounds_to_win: cfgFloor.roundsToWin,
        tier_label: cfgFloor.tierLabel
    };
}

function buildTowerLadder(candidates = [], playerProfile = {}, bossProfile = null) {
    const sorted = [...(Array.isArray(candidates) ? candidates : [])]
        .filter(c => c && c.pilares)
        .sort((a, b) => computeFighterPower(a) - computeFighterPower(b));

    const rawFloors = [];
    const totalSlots = 5;
    const reserveFinalBoss = Boolean(bossProfile);
    const colleagueSlots = reserveFinalBoss ? totalSlots - 1 : totalSlots;

    if (sorted.length > 0) {
        const picked = [];
        for (let i = 0; i < Math.min(colleagueSlots, sorted.length); i++) {
            const idx = sorted.length <= colleagueSlots
                ? i
                : Math.min(sorted.length - 1, Math.round((i / Math.max(1, colleagueSlots - 1)) * (sorted.length - 1)));
            picked.push(sorted[idx]);
        }
        picked.forEach((opp, idx) => {
            rawFloors.push({
                andar: idx + 1,
                is_boss_final: false,
                opponent: opp,
                baseAi: opp._ai_profile || deriveAiProfile(opp)
            });
        });
    }

    while (rawFloors.length < colleagueSlots) {
        const floorNum = rawFloors.length + 1;
        const bot = buildTowerBotProfile(floorNum, playerProfile);
        rawFloors.push({
            andar: floorNum,
            is_boss_final: false,
            opponent: bot,
            baseAi: deriveAiProfile(bot)
        });
    }

    if (reserveFinalBoss) {
        rawFloors.push({
            andar: 5,
            is_boss_final: true,
            opponent: {
                ...bossProfile,
                short_equipado: 'preto_ouro'
            },
            baseAi: deriveAiProfile(bossProfile)
        });
    }

    return rawFloors.slice(0, 5).map((f, i) => {
        const floorNum = i + 1;
        const scaled = scaleTowerFloorOpponent(f.opponent, floorNum, playerProfile, f.baseAi);
        return {
            andar: floorNum,
            is_boss_final: Boolean(f.is_boss_final || floorNum === 5),
            rounds_to_win: scaled.rounds_to_win,
            tier_label: scaled.tier_label,
            opponent: scaled.opponent,
            ai_profile: scaled.ai_profile
        };
    });
}

class ArenaPersistenceService {
    constructor() {
        this.tablesEnsured = false;
        this.pendingTowers = new Map();
    }

    async ensureTables() {
        if (this.tablesEnsured) return;

        await pool.query(`
            CREATE TABLE IF NOT EXISTS arena_carreira_aluno (
                aluno_id BIGINT UNSIGNED PRIMARY KEY,
                streak_atual INT UNSIGNED NOT NULL DEFAULT 0,
                melhor_streak INT UNSIGNED NOT NULL DEFAULT 0,
                total_vitorias_pvp INT UNSIGNED NOT NULL DEFAULT 0,
                total_boss_vitorias INT UNSIGNED NOT NULL DEFAULT 0,
                total_parries INT UNSIGNED NOT NULL DEFAULT 0,
                total_checks INT UNSIGNED NOT NULL DEFAULT 0,
                total_combos INT UNSIGNED NOT NULL DEFAULT 0,
                total_counters INT UNSIGNED NOT NULL DEFAULT 0,
                total_dodges INT UNSIGNED NOT NULL DEFAULT 0,
                total_perfect_rounds INT UNSIGNED NOT NULL DEFAULT 0,
                dna_lutas INT UNSIGNED NOT NULL DEFAULT 0,
                dna_socos INT UNSIGNED NOT NULL DEFAULT 0,
                dna_chutes INT UNSIGNED NOT NULL DEFAULT 0,
                dna_joelhos INT UNSIGNED NOT NULL DEFAULT 0,
                dna_clinch INT UNSIGNED NOT NULL DEFAULT 0,
                short_equipado VARCHAR(32) NOT NULL DEFAULT 'padrao',
                ringue_equipado VARCHAR(32) NOT NULL DEFAULT 'tatame',
                titulo_arena_equipado VARCHAR(64) NULL,
                frase_vitoria VARCHAR(80) NULL,
                torre_melhor_andar TINYINT UNSIGNED NOT NULL DEFAULT 0,
                torre_melhor_tempo_seg SMALLINT UNSIGNED NOT NULL DEFAULT 0,
                torre_ultima_data DATE NULL,
                cinturao_conquistas INT UNSIGNED NOT NULL DEFAULT 0,
                medalhas_json TEXT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS arena_cinturao (
                id INT UNSIGNED PRIMARY KEY DEFAULT 1,
                campeao_aluno_id BIGINT UNSIGNED NULL,
                defesas INT UNSIGNED NOT NULL DEFAULT 0,
                conquistado_em TIMESTAMP NULL DEFAULT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS arena_hall_fama (
                id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                temporada_nome VARCHAR(80) NOT NULL,
                periodo_dias TINYINT UNSIGNED NOT NULL DEFAULT 30,
                campeao_id BIGINT UNSIGNED NULL,
                campeao_nome VARCHAR(120) NOT NULL,
                campeao_pontos INT NOT NULL DEFAULT 0,
                vice_id BIGINT UNSIGNED NULL,
                vice_nome VARCHAR(120) NULL,
                vice_pontos INT NOT NULL DEFAULT 0,
                terceiro_id BIGINT UNSIGNED NULL,
                terceiro_nome VARCHAR(120) NULL,
                terceiro_pontos INT NOT NULL DEFAULT 0,
                encerrada_por VARCHAR(120) NULL,
                encerrada_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        try {
            const [cols] = await pool.query(`
                SELECT COLUMN_NAME
                FROM INFORMATION_SCHEMA.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = 'arena_partidas'
            `);
            const colSet = new Set(cols.map(c => c.COLUMN_NAME));
            if (!colSet.has('checks')) {
                await pool.query('ALTER TABLE arena_partidas ADD COLUMN checks SMALLINT UNSIGNED NOT NULL DEFAULT 0 AFTER parries');
            }
            if (!colSet.has('combos')) {
                await pool.query('ALTER TABLE arena_partidas ADD COLUMN combos SMALLINT UNSIGNED NOT NULL DEFAULT 0 AFTER checks');
            }
            if (!colSet.has('counters')) {
                await pool.query('ALTER TABLE arena_partidas ADD COLUMN counters SMALLINT UNSIGNED NOT NULL DEFAULT 0 AFTER combos');
            }
            if (!colSet.has('dodges')) {
                await pool.query('ALTER TABLE arena_partidas ADD COLUMN dodges SMALLINT UNSIGNED NOT NULL DEFAULT 0 AFTER counters');
            }
            if (!colSet.has('perfect_rounds')) {
                await pool.query('ALTER TABLE arena_partidas ADD COLUMN perfect_rounds TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER dodges');
            }
            if (!colSet.has('bounty_bonus')) {
                await pool.query('ALTER TABLE arena_partidas ADD COLUMN bounty_bonus SMALLINT UNSIGNED NOT NULL DEFAULT 0 AFTER pontos_oponente');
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
            if (enumType && !enumType.includes('torre')) {
                await pool.query("ALTER TABLE arena_partidas MODIFY COLUMN oponente_tipo ENUM('aluno', 'sparring_ia', 'boss_semanal', 'torre') NOT NULL DEFAULT 'aluno'");
            }
        } catch (migErr) {
            console.warn('[ArenaPersistence] Aviso ao migrar colunas:', migErr.message);
        }

        this.tablesEnsured = true;
    }

    _parseMedals(rawJson) {
        if (!rawJson) return [];
        try {
            const parsed = JSON.parse(rawJson);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }

    async getCareerMapByAlunoIds(alunoIds = []) {
        const cleanIds = Array.from(new Set(alunoIds.map(id => parseInt(id, 10)).filter(id => Number.isInteger(id) && id > 0)));
        const map = new Map();
        if (cleanIds.length === 0) return map;
        try {
            await this.ensureTables();
            const placeholders = cleanIds.map(() => '?').join(', ');
            const [rows] = await pool.query(
                `SELECT * FROM arena_carreira_aluno WHERE aluno_id IN (${placeholders})`,
                cleanIds
            );
            for (const row of rows) {
                map.set(Number(row.aluno_id), {
                    ...createEmptyCareer(row.aluno_id),
                    ...row,
                    aluno_id: Number(row.aluno_id),
                    medalhas_temporada: this._parseMedals(row.medalhas_json)
                });
            }
        } catch {
            // fail-safe
        }
        return map;
    }

    async getHeadToHeadMap(alunoId) {
        const aid = parseInt(alunoId, 10);
        const h2h = new Map();
        let maiorRivalId = null;
        if (!Number.isInteger(aid) || aid <= 0) return { h2h, maiorRivalId };

        try {
            await this.ensureTables();
            const [rows] = await pool.query(`
                SELECT
                    CASE WHEN desafiante_id = ? THEN oponente_id ELSE desafiante_id END AS rival_id,
                    SUM(CASE
                        WHEN (desafiante_id = ? AND vencedor_lado = 'desafiante')
                          OR (oponente_id = ? AND vencedor_lado = 'oponente') THEN 1
                        ELSE 0
                    END) AS vitorias,
                    SUM(CASE
                        WHEN (desafiante_id = ? AND vencedor_lado = 'oponente')
                          OR (oponente_id = ? AND vencedor_lado = 'desafiante') THEN 1
                        ELSE 0
                    END) AS derrotas,
                    COUNT(*) AS total
                FROM arena_partidas
                WHERE (desafiante_id = ? OR oponente_id = ?)
                  AND oponente_tipo = 'aluno'
                  AND oponente_id IS NOT NULL
                GROUP BY rival_id
                ORDER BY total DESC
            `, [aid, aid, aid, aid, aid, aid, aid]);

            let topTotal = 0;
            for (const r of rows) {
                const rid = Number(r.rival_id);
                if (!rid) continue;
                const total = Number(r.total || 0);
                h2h.set(rid, {
                    vitorias: Number(r.vitorias || 0),
                    derrotas: Number(r.derrotas || 0),
                    total
                });
                if (total >= 2 && total > topTotal) {
                    topTotal = total;
                    maiorRivalId = rid;
                }
            }
        } catch {
            // fail-safe
        }

        return { h2h, maiorRivalId };
    }

    async getBeltState() {
        try {
            await this.ensureTables();
            const [rows] = await pool.query(`
                SELECT c.campeao_aluno_id, c.defesas, c.conquistado_em,
                       a.nome_completo, a.foto_perfil_url,
                       gn.nome AS prajied_nome, gn.cor_hex_primaria AS prajied_cor
                FROM arena_cinturao c
                LEFT JOIN alunos a ON a.id = c.campeao_aluno_id AND a.deleted_at IS NULL AND a.status != 'inativo'
                LEFT JOIN aluno_graduacoes ag ON ag.id = (
                    SELECT ag2.id FROM aluno_graduacoes ag2
                    WHERE ag2.aluno_id = a.id AND ag2.atual = 1
                    ORDER BY ag2.id DESC LIMIT 1
                )
                LEFT JOIN graduacoes_niveis gn ON gn.id = ag.graduacao_nivel_id
                WHERE c.id = 1
                LIMIT 1
            `);
            if (!rows.length || !rows[0].campeao_aluno_id || !rows[0].nome_completo) {
                return { campeao_aluno_id: null, defesas: 0, conquistado_em: null, campeao: null };
            }
            const r = rows[0];
            return {
                campeao_aluno_id: Number(r.campeao_aluno_id),
                defesas: Number(r.defesas || 0),
                conquistado_em: r.conquistado_em,
                campeao: {
                    id: Number(r.campeao_aluno_id),
                    nome_curto: String(r.nome_completo || 'Atleta').trim().split(/\s+/).slice(0, 2).join(' '),
                    foto_perfil_url: r.foto_perfil_url || null,
                    prajied_nome: r.prajied_nome || 'Iniciante',
                    prajied_cor: r.prajied_cor || '#ffe34d'
                }
            };
        } catch {
            return { campeao_aluno_id: null, defesas: 0, conquistado_em: null, campeao: null };
        }
    }

    async applyBeltMatchResult({ desafianteId, oponenteId, venceu, oponenteTipo = 'aluno' }) {
        if (oponenteTipo !== 'aluno' || !desafianteId || !oponenteId) {
            return { changed: false, evento: null };
        }
        await this.ensureTables();
        const current = await this.getBeltState();
        const transition = resolveBeltTransition({
            currentChampionId: current.campeao_aluno_id,
            currentDefenses: current.defesas,
            desafianteId,
            oponenteId,
            venceu,
            oponenteTipo
        });

        if (!transition.changed) return transition;

        const isNewConquest = ['conquistou_vago', 'conquistou_vago_defensor', 'tomou_cinturao', 'perdeu_cinturao'].includes(transition.evento);
        await pool.query(
            `INSERT INTO arena_cinturao (id, campeao_aluno_id, defesas, conquistado_em)
             VALUES (1, ?, ?, ${isNewConquest ? 'NOW()' : 'COALESCE(conquistado_em, NOW())'})
             ON DUPLICATE KEY UPDATE
                campeao_aluno_id = VALUES(campeao_aluno_id),
                defesas = VALUES(defesas),
                conquistado_em = ${isNewConquest ? 'NOW()' : 'COALESCE(conquistado_em, NOW())'}`,
            [transition.novoCampeaoId, transition.novasDefesas]
        );

        if (isNewConquest && transition.novoCampeaoId) {
            await pool.query(
                `INSERT INTO arena_carreira_aluno (aluno_id, cinturao_conquistas)
                 VALUES (?, 1)
                 ON DUPLICATE KEY UPDATE cinturao_conquistas = cinturao_conquistas + 1`,
                [transition.novoCampeaoId]
            ).catch(() => {});
        }

        return transition;
    }

    async recordMatchCareerUpdate({ alunoId, oponenteId = null, oponenteTipo = 'aluno', venceu = false, telemetry = {} }) {
        await this.ensureTables();
        const chId = parseInt(alunoId, 10);
        const oppId = parseInt(oponenteId, 10);
        const parries = Number(telemetry.parries || 0);
        const checks = Number(telemetry.checks || 0);
        const combos = Number(telemetry.combos || 0);
        const counters = Number(telemetry.counters || 0);
        const dodges = Number(telemetry.dodges || 0);
        const perfectRounds = Number(telemetry.perfect_rounds || 0);
        const socos = Number(telemetry.socos || 0);
        const chutes = Number(telemetry.chutes || 0);
        const joelhos = Number(telemetry.joelhos || 0);
        const clinch = Number(telemetry.clinch || 0);

        let beforeTitles = [];
        let afterCareer = null;

        if (Number.isInteger(chId) && chId > 0) {
            const beforeMap = await this.getCareerMapByAlunoIds([chId]);
            const beforeCareer = beforeMap.get(chId) || createEmptyCareer(chId);
            beforeTitles = evaluateMasteryTitles(beforeCareer).filter(t => t.desbloqueado).map(t => t.id);

            const isPvp = oponenteTipo === 'aluno';
            const isBossWin = oponenteTipo === 'boss_semanal' && Boolean(venceu);
            const pvpWinAdd = isPvp && venceu ? 1 : 0;
            const newStreak = isPvp ? (venceu ? Number(beforeCareer.streak_atual || 0) + 1 : 0) : Number(beforeCareer.streak_atual || 0);
            const newBestStreak = Math.max(Number(beforeCareer.melhor_streak || 0), newStreak);

            await pool.query(
                `INSERT INTO arena_carreira_aluno (
                    aluno_id, streak_atual, melhor_streak, total_vitorias_pvp, total_boss_vitorias,
                    total_parries, total_checks, total_combos, total_counters, total_dodges, total_perfect_rounds,
                    dna_lutas, dna_socos, dna_chutes, dna_joelhos, dna_clinch
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE
                    streak_atual = VALUES(streak_atual),
                    melhor_streak = GREATEST(melhor_streak, VALUES(melhor_streak)),
                    total_vitorias_pvp = total_vitorias_pvp + VALUES(total_vitorias_pvp),
                    total_boss_vitorias = total_boss_vitorias + VALUES(total_boss_vitorias),
                    total_parries = total_parries + VALUES(total_parries),
                    total_checks = total_checks + VALUES(total_checks),
                    total_combos = total_combos + VALUES(total_combos),
                    total_counters = total_counters + VALUES(total_counters),
                    total_dodges = total_dodges + VALUES(total_dodges),
                    total_perfect_rounds = total_perfect_rounds + VALUES(total_perfect_rounds),
                    dna_lutas = dna_lutas + 1,
                    dna_socos = dna_socos + VALUES(dna_socos),
                    dna_chutes = dna_chutes + VALUES(dna_chutes),
                    dna_joelhos = dna_joelhos + VALUES(dna_joelhos),
                    dna_clinch = dna_clinch + VALUES(dna_clinch)`,
                [
                    chId, newStreak, newBestStreak, pvpWinAdd, isBossWin ? 1 : 0,
                    parries, checks, combos, counters, dodges, perfectRounds,
                    socos, chutes, joelhos, clinch
                ]
            );

            const afterMap = await this.getCareerMapByAlunoIds([chId]);
            afterCareer = afterMap.get(chId) || createEmptyCareer(chId);
        }

        // Atualiza sequência do defensor fantasma no PvP
        if (oponenteTipo === 'aluno' && Number.isInteger(oppId) && oppId > 0) {
            if (!venceu) {
                const oppMap = await this.getCareerMapByAlunoIds([oppId]);
                const oppCareer = oppMap.get(oppId) || createEmptyCareer(oppId);
                const oppNewStreak = Number(oppCareer.streak_atual || 0) + 1;
                const oppBest = Math.max(Number(oppCareer.melhor_streak || 0), oppNewStreak);
                await pool.query(
                    `INSERT INTO arena_carreira_aluno (aluno_id, streak_atual, melhor_streak, total_vitorias_pvp)
                     VALUES (?, ?, ?, 1)
                     ON DUPLICATE KEY UPDATE
                        streak_atual = VALUES(streak_atual),
                        melhor_streak = GREATEST(melhor_streak, VALUES(melhor_streak)),
                        total_vitorias_pvp = total_vitorias_pvp + 1`,
                    [oppId, oppNewStreak, oppBest]
                ).catch(() => {});
            } else {
                await pool.query(
                    `UPDATE arena_carreira_aluno SET streak_atual = 0 WHERE aluno_id = ?`,
                    [oppId]
                ).catch(() => {});
            }
        }

        const afterTitles = afterCareer ? evaluateMasteryTitles(afterCareer).filter(t => t.desbloqueado) : [];
        const beforeSet = new Set(beforeTitles);
        const novosTitulos = afterTitles.filter(t => !beforeSet.has(t.id));

        return {
            career: afterCareer,
            novos_titulos: novosTitulos
        };
    }

    async getHallOfFame(limit = 12) {
        try {
            await this.ensureTables();
            const safeLimit = Math.max(1, Math.min(30, parseInt(limit, 10) || 12));
            const [rows] = await pool.query(
                `SELECT id, temporada_nome, periodo_dias, campeao_id, campeao_nome, campeao_pontos,
                        vice_id, vice_nome, vice_pontos, terceiro_id, terceiro_nome, terceiro_pontos,
                        encerrada_por, encerrada_em
                 FROM arena_hall_fama
                 ORDER BY id DESC
                 LIMIT ?`,
                [safeLimit]
            );
            return rows.map(r => ({
                id: Number(r.id),
                temporada_nome: r.temporada_nome,
                periodo_dias: Number(r.periodo_dias || 30),
                campeao_id: r.campeao_id ? Number(r.campeao_id) : null,
                campeao_nome: r.campeao_nome,
                campeao_pontos: Number(r.campeao_pontos || 0),
                vice_id: r.vice_id ? Number(r.vice_id) : null,
                vice_nome: r.vice_nome || null,
                vice_pontos: Number(r.vice_pontos || 0),
                terceiro_id: r.terceiro_id ? Number(r.terceiro_id) : null,
                terceiro_nome: r.terceiro_nome || null,
                terceiro_pontos: Number(r.terceiro_pontos || 0),
                encerrada_por: r.encerrada_por || null,
                encerrada_em: r.encerrada_em
            }));
        } catch {
            return [];
        }
    }

    async archiveSeason({ temporadaNome, periodoDias = 30, rankingRows = [], encerradaPor = 'Administrador' }) {
        await this.ensureTables();
        const cleanName = String(temporadaNome || '')
            .replace(/[\r\n\t<>]/g, ' ')
            .trim()
            .slice(0, 60);
        const finalName = cleanName.length >= 3
            ? cleanName
            : `Temporada ${new Intl.DateTimeFormat('pt-BR', { month: 'short', year: 'numeric' }).format(new Date())}`;

        if (!Array.isArray(rankingRows) || rankingRows.length === 0) {
            return { ok: false, error: 'Não há lutas PvP registradas nesta janela para encerrar temporada.' };
        }

        const p1 = rankingRows[0];
        const p2 = rankingRows[1] || null;
        const p3 = rankingRows[2] || null;

        const [ins] = await pool.query(
            `INSERT INTO arena_hall_fama (
                temporada_nome, periodo_dias,
                campeao_id, campeao_nome, campeao_pontos,
                vice_id, vice_nome, vice_pontos,
                terceiro_id, terceiro_nome, terceiro_pontos,
                encerrada_por
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                finalName,
                Math.max(7, Math.min(90, Number(periodoDias || 30))),
                Number(p1.aluno_id),
                String(p1.nome_completo || p1.nome_curto || 'Atleta').slice(0, 120),
                Number(p1.pontos_ranking || 0),
                p2 ? Number(p2.aluno_id) : null,
                p2 ? String(p2.nome_completo || p2.nome_curto || 'Atleta').slice(0, 120) : null,
                p2 ? Number(p2.pontos_ranking || 0) : 0,
                p3 ? Number(p3.aluno_id) : null,
                p3 ? String(p3.nome_completo || p3.nome_curto || 'Atleta').slice(0, 120) : null,
                p3 ? Number(p3.pontos_ranking || 0) : 0,
                String(encerradaPor || 'Admin').slice(0, 120)
            ]
        );

        // Grava medalha permanente no perfil dos top 3
        const podiumAwards = [
            { row: p1, lugar: 1, label: `🏆 1º Lugar • ${finalName}` },
            { row: p2, lugar: 2, label: `🥈 2º Lugar • ${finalName}` },
            { row: p3, lugar: 3, label: `🥉 3º Lugar • ${finalName}` }
        ].filter(x => x.row && Number(x.row.aluno_id) > 0);

        const podiumIds = podiumAwards.map(x => Number(x.row.aluno_id));
        const careerMap = await this.getCareerMapByAlunoIds(podiumIds);

        for (const item of podiumAwards) {
            const aid = Number(item.row.aluno_id);
            const cur = careerMap.get(aid) || createEmptyCareer(aid);
            const medals = Array.isArray(cur.medalhas_temporada) ? [...cur.medalhas_temporada] : [];
            medals.unshift({ lugar: item.lugar, label: item.label, pontos: Number(item.row.pontos_ranking || 0) });
            const trimmedMedals = JSON.stringify(medals.slice(0, 15));
            await pool.query(
                `INSERT INTO arena_carreira_aluno (aluno_id, medalhas_json)
                 VALUES (?, ?)
                 ON DUPLICATE KEY UPDATE medalhas_json = VALUES(medalhas_json)`,
                [aid, trimmedMedals]
            ).catch(() => {});
        }

        return { ok: true, id: ins.insertId, temporada_nome: finalName };
    }

    async saveCosmeticsLoadout(alunoId, payload = {}, unlocked = { shorts: [], ringues: [], titles: [] }) {
        await this.ensureTables();
        const aid = parseInt(alunoId, 10);
        const allowedShorts = new Set((unlocked.shorts || []).filter(s => s.desbloqueado).map(s => s.id));
        const allowedStages = new Set((unlocked.ringues || []).filter(r => r.desbloqueado).map(r => r.id));
        const allowedTitles = new Set((unlocked.titles || []).filter(t => t.desbloqueado).map(t => t.id));

        const reqShort = String(payload.short_equipado || 'padrao').trim();
        const reqStage = String(payload.ringue_equipado || 'tatame').trim();
        const reqTitle = payload.titulo_arena_equipado ? String(payload.titulo_arena_equipado).trim() : null;

        if (!allowedShorts.has(reqShort)) {
            return { ok: false, status: 403, error: 'Este Short ainda não foi desbloqueado!' };
        }
        if (!allowedStages.has(reqStage)) {
            return { ok: false, status: 403, error: 'Este Ringue ainda não foi desbloqueado!' };
        }
        if (reqTitle && !allowedTitles.has(reqTitle)) {
            return { ok: false, status: 403, error: 'Este Título de Maestria ainda não foi desbloqueado!' };
        }

        const frase = sanitizeVictoryQuote(payload.frase_vitoria);
        await pool.query(
            `INSERT INTO arena_carreira_aluno (aluno_id, short_equipado, ringue_equipado, titulo_arena_equipado, frase_vitoria)
             VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                short_equipado = VALUES(short_equipado),
                ringue_equipado = VALUES(ringue_equipado),
                titulo_arena_equipado = VALUES(titulo_arena_equipado),
                frase_vitoria = VALUES(frase_vitoria)`,
            [aid, reqShort, reqStage, reqTitle, frase]
        );

        return {
            ok: true,
            data: {
                short_equipado: reqShort,
                ringue_equipado: reqStage,
                titulo_arena_equipado: reqTitle,
                frase_vitoria: frase
            }
        };
    }

    async getTowerLeaderboard(limit = 10) {
        try {
            await this.ensureTables();
            const safeLimit = Math.max(1, Math.min(20, parseInt(limit, 10) || 10));
            const [rows] = await pool.query(`
                SELECT c.aluno_id, c.torre_melhor_andar, c.torre_melhor_tempo_seg,
                       a.nome_completo, a.foto_perfil_url,
                       gn.nome AS prajied_nome, gn.cor_hex_primaria AS prajied_cor
                FROM arena_carreira_aluno c
                JOIN alunos a ON a.id = c.aluno_id AND a.deleted_at IS NULL AND a.status != 'inativo'
                LEFT JOIN aluno_graduacoes ag ON ag.id = (
                    SELECT ag2.id FROM aluno_graduacoes ag2
                    WHERE ag2.aluno_id = a.id AND ag2.atual = 1
                    ORDER BY ag2.id DESC LIMIT 1
                )
                LEFT JOIN graduacoes_niveis gn ON gn.id = ag.graduacao_nivel_id
                WHERE c.torre_melhor_andar > 0
                ORDER BY c.torre_melhor_andar DESC, c.torre_melhor_tempo_seg ASC, a.nome_completo ASC
                LIMIT ?
            `, [safeLimit]);
            return rows.map((r, idx) => ({
                posicao: idx + 1,
                aluno_id: Number(r.aluno_id),
                nome_curto: String(r.nome_completo || 'Atleta').trim().split(/\s+/).slice(0, 2).join(' '),
                foto_perfil_url: r.foto_perfil_url || null,
                prajied_nome: r.prajied_nome || 'Iniciante',
                prajied_cor: r.prajied_cor || '#38bdf8',
                torre_melhor_andar: Number(r.torre_melhor_andar || 0),
                torre_melhor_tempo_seg: Number(r.torre_melhor_tempo_seg || 0)
            }));
        } catch {
            return [];
        }
    }

    async recordTowerResult({ alunoId, andarAlcancado, duracaoSegundos, telemetry = {} }) {
        await this.ensureTables();
        const aid = parseInt(alunoId, 10);
        const andar = Math.max(0, Math.min(5, parseInt(andarAlcancado || 0, 10) || 0));
        const dur = Math.max(4, Math.min(900, parseInt(duracaoSegundos || 10, 10) || 10));

        if (!Number.isInteger(aid) || aid <= 0) {
            return { andar_alcancado: andar, novo_recorde: false, novos_titulos: [] };
        }

        const beforeMap = await this.getCareerMapByAlunoIds([aid]);
        const before = beforeMap.get(aid) || createEmptyCareer(aid);
        const beforeTitles = evaluateMasteryTitles(before).filter(t => t.desbloqueado).map(t => t.id);

        const prevAndar = Number(before.torre_melhor_andar || 0);
        const prevTempo = Number(before.torre_melhor_tempo_seg || 0);
        const isNewBest = andar > prevAndar || (andar > 0 && andar === prevAndar && (prevTempo === 0 || dur < prevTempo));

        const nextBestAndar = Math.max(prevAndar, andar);
        const nextBestTempo = isNewBest ? dur : prevTempo;

        await pool.query(
            `INSERT INTO arena_carreira_aluno (
                aluno_id, torre_melhor_andar, torre_melhor_tempo_seg,
                total_parries, total_checks, total_combos, total_counters, total_dodges, total_perfect_rounds
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
                torre_melhor_andar = GREATEST(torre_melhor_andar, VALUES(torre_melhor_andar)),
                torre_melhor_tempo_seg = ?,
                total_parries = total_parries + VALUES(total_parries),
                total_checks = total_checks + VALUES(total_checks),
                total_combos = total_combos + VALUES(total_combos),
                total_counters = total_counters + VALUES(total_counters),
                total_dodges = total_dodges + VALUES(total_dodges),
                total_perfect_rounds = total_perfect_rounds + VALUES(total_perfect_rounds)`,
            [
                aid,
                nextBestAndar,
                nextBestTempo,
                Number(telemetry.parries || 0),
                Number(telemetry.checks || 0),
                Number(telemetry.combos || 0),
                Number(telemetry.counters || 0),
                Number(telemetry.dodges || 0),
                Number(telemetry.perfect_rounds || 0),
                nextBestTempo
            ]
        );

        await pool.query(
            `INSERT INTO arena_partidas (
                desafiante_id, oponente_id, oponente_tipo, vencedor_lado,
                rounds_desafiante, rounds_oponente, duracao_segundos,
                parries, checks, combos, counters, dodges, perfect_rounds,
                criticos, especiais_usados, dano_causado
            ) VALUES (?, NULL, 'torre', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                aid,
                andar >= 5 ? 'desafiante' : 'oponente',
                andar,
                andar >= 5 ? 0 : 1,
                dur,
                Number(telemetry.parries || 0),
                Number(telemetry.checks || 0),
                Number(telemetry.combos || 0),
                Number(telemetry.counters || 0),
                Number(telemetry.dodges || 0),
                Number(telemetry.perfect_rounds || 0),
                Number(telemetry.criticos || 0),
                Number(telemetry.especiais_usados || 0),
                Number(telemetry.dano_causado || 0)
            ]
        );

        const afterMap = await this.getCareerMapByAlunoIds([aid]);
        const after = afterMap.get(aid) || createEmptyCareer(aid);
        const beforeSet = new Set(beforeTitles);
        const novosTitulos = evaluateMasteryTitles(after).filter(t => t.desbloqueado && !beforeSet.has(t.id));

        return {
            andar_alcancado: andar,
            melhor_andar: nextBestAndar,
            melhor_tempo_seg: nextBestTempo,
            novo_recorde: isNewBest,
            novos_titulos: novosTitulos
        };
    }

    _pruneExpiredTowers() {
        const now = Date.now();
        for (const [token, session] of this.pendingTowers.entries()) {
            if (!session || (now - session.createdAtMs) > TOWER_SESSION_TTL_MS) {
                this.pendingTowers.delete(token);
            }
        }
    }

    createTowerSession(desafianteId) {
        this._pruneExpiredTowers();
        const token = crypto.randomBytes(24).toString('hex');
        const session = {
            torre_token: token,
            desafiante_id: Number(desafianteId),
            createdAtMs: Date.now()
        };
        this.pendingTowers.set(token, session);
        return session;
    }

    consumeTowerSession(token, desafianteId) {
        this._pruneExpiredTowers();
        const cleanToken = typeof token === 'string' ? token.trim() : '';
        if (!cleanToken) return null;
        const session = this.pendingTowers.get(cleanToken);
        if (!session) return null;
        if (Number(session.desafiante_id) !== Number(desafianteId)) return null;
        this.pendingTowers.delete(token);
        return session;
    }
}

const arenaPersistenceService = new ArenaPersistenceService();

module.exports = {
    MASTERY_TITLES,
    COSMETIC_SHORTS,
    COSMETIC_STAGES,
    createEmptyCareer,
    calculateBountyBonus,
    resolveBeltTransition,
    applyGhostDnaToAi,
    evaluateMasteryTitles,
    evaluateUnlockedCosmetics,
    sanitizeVictoryQuote,
    scaleTowerFloorOpponent,
    buildTowerLadder,
    ArenaPersistenceService,
    arenaPersistenceService
};
