(() => {
  const escapeHtml = (str) => {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };

  const urlParams = new URLSearchParams(window.location.search);
  const queryAlunoId = urlParams.get('aluno_id');
  const backBtn = document.getElementById('btnBackToArena');
  if (backBtn && queryAlunoId) {
    backBtn.href = `/arena-muay-thai/?aluno_id=${encodeURIComponent(queryAlunoId)}`;
  }

  async function loadMyProgress() {
    const titleEl = document.getElementById('liveEvoTitle');
    const subEl = document.getElementById('liveEvoSubtitle');
    const gridEl = document.getElementById('liveBonusGrid');
    const token = localStorage.getItem('auth_token') || localStorage.getItem('kaizen_token') || localStorage.getItem('token') || '';

    if (!token) {
      if (subEl) subEl.textContent = 'Entre no Portal do Aluno para visualizar suas vantagens ativas de graduação, presença, avaliação e missões.';
      return;
    }

    try {
      const apiPath = queryAlunoId
        ? `/api/aluno/arena/lobby?aluno_id=${encodeURIComponent(queryAlunoId)}`
        : '/api/aluno/arena/lobby';
      const res = await fetch(apiPath, { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.data?.player) throw new Error('Sem sessão ativa');

      const p = data.data.player;
      const b = p.bonus_evolucao || {};
      const grad = b.graduacao || {};
      const pres = b.presenca || {};
      const mis = b.missoes || {};

      if (titleEl) titleEl.textContent = `${p.nome_curto} — Rank ${p.rank} (${p.prajied_nome})`;
      if (subEl) {
        subEl.textContent = p.avaliado_pelo_professor
          ? `Arquétipo: ${p.arquetipo?.titulo || 'Equilibrado'} • Especial: ${p.especial_assinatura?.nome || 'Golpe do Tigre'}`
          : 'Ficha Novato (1/20 por atributo): faça sua Avaliação RPG com o professor para destravar seus pilares reais!';
      }
      if (gridEl) {
        gridEl.innerHTML = `
          <div class="live-bonus-chip">
            🥋 Graduação (${escapeHtml(p.prajied_nome)})
            <strong>+${Number(grad.hp_bonus || 0)} HP • +${Number(grad.dano_bonus_pct || 0)}% Dano</strong>
          </div>
          <div class="live-bonus-chip">
            📋 Avaliação RPG
            <strong>${p.avaliado_pelo_professor ? `Score ${Number(p.score_total || 0).toFixed(0)}/100` : 'Novato (1/20)'}</strong>
          </div>
          <div class="live-bonus-chip">
            🔥 Presença (${Number(pres.checkins_30d || 0)} em 30d)
            <strong>${pres.em_ritmo_treino ? '+5% Fôlego/s • ' : ''}+${Number(pres.stamina_bonus || 0)} Fôlego Máx.</strong>
          </div>
          <div class="live-bonus-chip">
            🎯 Tarefas Desafio (${Number(mis.concluidas || 0)})
            <strong>+${Number(mis.especial_bonus_pct || 0)}% Especial • +${Number(mis.crit_bonus_pct || 0)}% Crít.</strong>
          </div>
        `;
      }
    } catch {
      if (subEl) subEl.textContent = 'Jogue pela aba Arena no Portal do Aluno para acompanhar seus bônus reais em tempo real.';
    }
  }

  loadMyProgress();
})();
