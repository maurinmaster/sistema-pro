process.env.NODE_ENV = 'test';
require('dotenv').config();

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const {
    calculateAge,
    validateMinorGuardian,
    evaluateCheckinEligibility,
    classifyPlanTransition,
    getCurrentDueDay,
    normalizeDueDay,
    parseDueDay,
    computeNextDueDate,
    hasValidImageSignature
} = require('../services/domainRules');

const UI = require('../public/js/ui');
const { JWT_SECRET, createRateLimiter } = require('../middlewares/auth');
const app = require('../server');
const pool = require('../db/connection');

// ============================================================================
// 1. TESTES UNITÁRIOS DE REGRAS DE DOMÍNIO (services/domainRules.js)
// ============================================================================
test('Regras de Domínio: calculateAge e validateMinorGuardian', () => {
    const refDate = new Date('2026-10-28T12:00:00Z');

    assert.equal(calculateAge('2012-06-15', refDate), 14);
    assert.equal(calculateAge('1995-04-12', refDate), 31);
    assert.equal(calculateAge('invalid-date', refDate), null);

    // Menor sem responsável deve ser rejeitado
    const minorFail = validateMinorGuardian('2012-06-15', '', '', refDate);
    assert.equal(minorFail.valid, false);
    assert.equal(minorFail.isMinor, true);

    // Menor com nome e telefone de responsável deve ser aprovado
    const minorOk = validateMinorGuardian('2012-06-15', 'Marcos Carvalho', '(11) 98833-1100', refDate);
    assert.equal(minorOk.valid, true);
    assert.equal(minorOk.isMinor, true);

    // Maior de idade não exige responsável
    const adultOk = validateMinorGuardian('1998-09-23', null, null, refDate);
    assert.equal(adultOk.valid, true);
    assert.equal(adultOk.isMinor, false);
});

test('Regras de Domínio: evaluateCheckinEligibility', () => {
    assert.deepEqual(evaluateCheckinEligibility('bloqueado', 0), {
        status: 'bloqueado',
        motivoBloqueio: 'Aluno bloqueado na secretaria'
    });
    assert.deepEqual(evaluateCheckinEligibility('trancado', 0), {
        status: 'bloqueado',
        motivoBloqueio: 'Matrícula trancada'
    });
    assert.deepEqual(evaluateCheckinEligibility('inativo', 0), {
        status: 'bloqueado',
        motivoBloqueio: 'Aluno inativo'
    });
    assert.deepEqual(evaluateCheckinEligibility('ativo', 2), {
        status: 'aprovado',
        motivoBloqueio: 'Possui fatura em atraso (Notificado)'
    });
    assert.deepEqual(evaluateCheckinEligibility('ativo', 0), {
        status: 'aprovado',
        motivoBloqueio: null
    });
});

test('Regras de Domínio: classifyPlanTransition e computeNextDueDate', () => {
    const upgrade = classifyPlanTransition(159.90, 219.90, undefined);
    assert.equal(upgrade.isUpgrade, true);
    assert.equal(upgrade.tipoTransicao, 'upgrade');
    assert.equal(upgrade.valorFinal, 219.90);

    const downgradeComAcordo = classifyPlanTransition(219.90, 169.90, 149.90);
    assert.equal(downgradeComAcordo.isUpgrade, false);
    assert.equal(downgradeComAcordo.tipoTransicao, 'downgrade');
    assert.equal(downgradeComAcordo.valorFinal, 149.90);

    const refDate = new Date('2026-10-20T12:00:00Z');
    const nextMonth = computeNextDueDate(10, refDate, 'next_month_if_past');
    assert.equal(nextMonth.competencia, '2026-10');
    assert.equal(nextMonth.dataVencimento, '2026-11-10');
});

test('Regras de Domínio: dia de vencimento 1..31 e ajuste seguro em meses curtos', () => {
    assert.equal(parseDueDay('1').valid, true);
    assert.equal(parseDueDay('1').value, 1);
    assert.equal(parseDueDay('27').value, 27);
    assert.equal(parseDueDay(31).value, 31);

    const refHoje = new Date('2026-11-27T12:00:00Z');
    const currentFromEmpty = parseDueDay('', refHoje);
    assert.equal(currentFromEmpty.valid, true);
    assert.equal(currentFromEmpty.value, 27);
    assert.equal(getCurrentDueDay(refHoje), 27);
    assert.equal(normalizeDueDay(undefined, 27), 27);

    assert.equal(parseDueDay(0).valid, false);
    assert.equal(parseDueDay(32).valid, false);
    assert.equal(parseDueDay(-5).valid, false);
    assert.equal(parseDueDay('abc').valid, false);
    assert.equal(parseDueDay('10.5').valid, false);

    // Suporte completo até dia 31 com clamping em meses de 28/29/30 dias
    assert.deepEqual(computeNextDueDate(31, new Date('2026-01-15T12:00:00Z'), 'keep_current_month'), {
        competencia: '2026-01',
        dataVencimento: '2026-01-31'
    });
    assert.deepEqual(computeNextDueDate(31, new Date('2026-04-10T12:00:00Z'), 'keep_current_month'), {
        competencia: '2026-04',
        dataVencimento: '2026-04-30'
    });
    assert.deepEqual(computeNextDueDate(31, new Date('2026-02-10T12:00:00Z'), 'keep_current_month'), {
        competencia: '2026-02',
        dataVencimento: '2026-02-28'
    });
    assert.deepEqual(computeNextDueDate(31, new Date('2028-02-10T12:00:00Z'), 'keep_current_month'), {
        competencia: '2028-02',
        dataVencimento: '2028-02-29'
    });

    // Mesmo dia do vencimento no mês atual não empurra para o próximo mês
    assert.deepEqual(computeNextDueDate(31, new Date('2026-01-31T12:00:00Z'), 'next_month_if_past'), {
        competencia: '2026-01',
        dataVencimento: '2026-01-31'
    });
    // Dia passado avançando para mês curto (Janeiro dia 30 -> vencimento dia 29 em Fevereiro -> 28/02)
    assert.deepEqual(computeNextDueDate(29, new Date('2026-01-30T12:00:00Z'), 'next_month_if_past'), {
        competencia: '2026-01',
        dataVencimento: '2026-02-28'
    });
    // Default quando diaVencimento omitido = dia atual da referência
    assert.deepEqual(computeNextDueDate(undefined, new Date('2026-11-27T12:00:00Z'), 'keep_current_month'), {
        competencia: '2026-11',
        dataVencimento: '2026-11-27'
    });

    const uiDay = UI.getCurrentDayOfMonth(new Date('2026-11-27T12:00:00Z'));
    assert.equal(uiDay, 27);
});

// ============================================================================
// 2. TESTES DE SANITIZAÇÃO XSS E EVENTBUS NO FRONTEND (public/js/ui.js)
// ============================================================================
test('Segurança Frontend: UI.escapeHtml, UI.sanitizeUrl e UI.sanitizeColor', () => {
    const xssPayload = `<img src=x onerror="alert('xss')">&'`;
    const escaped = UI.escapeHtml(xssPayload);
    assert.ok(!escaped.includes('<img'));
    assert.equal(escaped, '&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;&amp;&#39;');

    // Bloqueio de javascript: e data: em URLs de imagens
    assert.equal(UI.sanitizeUrl('javascript:alert(1)', '/fallback.png'), '/fallback.png');
    assert.equal(UI.sanitizeUrl('data:text/html,<script>alert(1)</script>', '/fallback.png'), '/fallback.png');
    assert.equal(UI.sanitizeUrl('/uploads/alunos/aluno-123.jpg', '/fallback.png'), '/uploads/alunos/aluno-123.jpg');
    assert.equal(UI.sanitizeUrl('/assets/icones-conquistas/trofeu-dourado.webp', '/fallback.png'), '/assets/icones-conquistas/trofeu-dourado.webp');
    assert.equal(UI.sanitizeUrl('/assets/../secret.png', '/fallback.png'), '/fallback.png');
    assert.equal(UI.sanitizeUrl('/uploads/../secret.png', '/fallback.png'), '/fallback.png');

    // URLs seguras para atribuição direta em DOM (img.src / a.href) preservando '&'
    assert.equal(
        UI.getSafeImageUrl('https://ui-avatars.com/api/?name=Ana&background=0284c7&color=fff', '/fallback.png'),
        'https://ui-avatars.com/api/?name=Ana&background=0284c7&color=fff'
    );
    assert.equal(UI.getSafeImageUrl('/uploads/alunos/foto.webp', ''), '/uploads/alunos/foto.webp');
    assert.equal(UI.getSafeImageUrl('/assets/icones-conquistas/luvas-douradas.webp', ''), '/assets/icones-conquistas/luvas-douradas.webp');
    assert.equal(UI.getSafeImageUrl('/assets/../secret.png', '/fallback.png'), '/fallback.png');
    assert.equal(UI.getSafeImageUrl('/uploads/../secret.png', '/fallback.png'), '/fallback.png');
    assert.equal(UI.getSafeImageUrl('javascript:alert(1)', '/fallback.png'), '/fallback.png');
    assert.equal(UI.getSafeImageUrl('data:text/html,<script>', '/fallback.png'), '/fallback.png');
    assert.equal(UI.getSafeImageUrl('https://exemplo.com/a b.jpg', '/fallback.png'), '/fallback.png');
    assert.equal(UI.getSafeImageUrl('https://exemplo.com/<script>', '/fallback.png'), '/fallback.png');

    // Bloqueio de CSS injection em cores
    assert.equal(UI.sanitizeColor('red; background:url(javascript:alert(1))', '#000000'), '#000000');
    assert.equal(UI.sanitizeColor('#2563EB', '#000000'), '#2563EB');

    // EventBus desacoplado
    let receivedPayload = null;
    UI.on('test:event', (data) => { receivedPayload = data; });
    UI.emit('test:event', { alunoId: 42 });
    assert.deepEqual(receivedPayload, { alunoId: 42 });

    // Formatação tolerante de entradas (Lei de Postel)
    assert.equal(UI.formatCPF('12345678901'), '123.456.789-01');
    assert.equal(UI.formatPhone('11988887777'), '(11) 98888-7777');
    assert.equal(UI.formatPhone('1133334444'), '(11) 3333-4444');
});

// ============================================================================
// 3. TESTES DE ASSINATURA BINÁRIA (MAGIC BYTES) DE UPLOAD (routes/alunos.js)
// ============================================================================
test('Segurança de Upload: hasValidImageSignature valida magic bytes reais', () => {
    const tmpDir = os.tmpdir();
    const validJpg = path.join(tmpDir, `test-valid-${Date.now()}.jpg`);
    const validPng = path.join(tmpDir, `test-valid-${Date.now()}.png`);
    const validGif = path.join(tmpDir, `test-valid-${Date.now()}.gif`);
    const fakeJpg = path.join(tmpDir, `test-fake-${Date.now()}.jpg`);

    try {
        // JPEG real começa com FF D8 FF E0
        fs.writeFileSync(validJpg, Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01]));
        // PNG real começa com 89 50 4E 47 0D 0A 1A 0A
        fs.writeFileSync(validPng, Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D]));
        // GIF real começa com GIF89a
        fs.writeFileSync(validGif, Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00', 'binary'));
        // Arquivo malicioso disfarçado de .jpg
        fs.writeFileSync(fakeJpg, '<?php system($_GET["cmd"]); ?>');

        assert.equal(hasValidImageSignature(validJpg), true);
        assert.equal(hasValidImageSignature(validPng), true);
        assert.equal(hasValidImageSignature(validGif), true);
        assert.equal(hasValidImageSignature(fakeJpg), false);
    } finally {
        [validJpg, validPng, validGif, fakeJpg].forEach(f => {
            try { fs.unlinkSync(f); } catch { /* ignore */ }
        });
    }
});

// ============================================================================
// 4. TESTES DE INTEGRAÇÃO HTTP: AUTENTICAÇÃO, RBAC, HEADERS E RATE LIMITER
// ============================================================================
test('Segurança da API: Headers HTTP, Autenticação Obrigatória e RBAC por Cargo', async () => {
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        // 4.1. Verifica cabeçalhos de segurança no Healthcheck
        const healthRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthRes.status, 200);
        assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
        assert.equal(healthRes.headers.get('x-powered-by'), null);
        assert.ok(healthRes.headers.get('content-security-policy')?.includes("default-src 'self'"));

        // 4.2. Rotas protegidas devem negar acesso sem token (HTTP 401)
        const protectedEndpoints = [
            '/api/dashboard/stats',
            '/api/alunos',
            '/api/modalidades',
            '/api/modalidades/equipe/professores',
            '/api/planos',
            '/api/checkins/turmas',
            '/api/faturas'
        ];

        for (const endpoint of protectedEndpoints) {
            const res = await fetch(`${baseUrl}${endpoint}`);
            assert.equal(res.status, 401, `Endpoint ${endpoint} deveria exigir autenticação (401)`);
        }

        // 4.3. RBAC: Perfil 'professor' deve ser bloqueado (HTTP 403) em rotas financeiras e administrativas
        const profToken = jwt.sign(
            { id: 2, nome: 'Prof. Teste', email: 'prof@ctpro.com.br', cargo: 'professor' },
            JWT_SECRET,
            { algorithm: 'HS256', expiresIn: '5m' }
        );

        const faturasRes = await fetch(`${baseUrl}/api/faturas`, {
            headers: { Authorization: `Bearer ${profToken}` }
        });
        assert.equal(faturasRes.status, 403, 'Professor não deve acessar listagem de faturas');

        const deleteAlunoRes = await fetch(`${baseUrl}/api/alunos/1`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${profToken}` }
        });
        assert.equal(deleteAlunoRes.status, 403, 'Professor não deve poder excluir/inativar alunos');
    } finally {
        server.close();
    }
});

// ============================================================================
// 5. TESTES DO NOVO SISTEMA DE AUTO-CADASTRO E AUTENTICAÇÃO RELACIONAL
// ============================================================================
test('Segurança e Autenticação: Fluxo completo de Auto-cadastro, Verificação de E-mail, Auditoria e Sessões', async () => {
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    const testEmail = `atleta.teste.${Date.now()}@exemplo.com`;

    try {
        // 5.1. Validação de menor de 18 anos sem responsável deve retornar HTTP 400
        const minorFailRes = await fetch(`${baseUrl}/api/auth/cadastro-aluno`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                nome_completo: 'Jovem Guerreiro Menor',
                data_nascimento: '2012-05-10',
                genero: 'M',
                email: testEmail,
                senha: 'senhaSegura123',
                telefone_whatsapp: '(11) 99999-1111',
                responsavel_nome: '',
                responsavel_telefone: ''
            })
        });
        assert.equal(minorFailRes.status, 400, 'Cadastro de menor sem responsável deve ser rejeitado');
        const minorFailBody = await minorFailRes.json();
        assert.equal(minorFailBody.success, false);

        // 5.1b. Cadastro sem foto de perfil deve ser rejeitado (foto obrigatória)
        const noPhotoRes = await fetch(`${baseUrl}/api/auth/cadastro-aluno`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                nome_completo: 'Guerreiro Sem Foto',
                data_nascimento: '1998-07-20',
                genero: 'M',
                email: testEmail,
                senha: 'minhaSenhaForte2026',
                telefone_whatsapp: '(11) 98888-2222',
                consentimento_biometria_lgpd: 1
            })
        });
        assert.equal(noPhotoRes.status, 400, 'Cadastro sem foto de perfil deve ser rejeitado');
        const noPhotoBody = await noPhotoRes.json();
        assert.equal(noPhotoBody.success, false);

        // 5.2. Auto-cadastro bem-sucedido com dados válidos
        const cadRes = await fetch(`${baseUrl}/api/auth/cadastro-aluno`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                nome_completo: 'Guerreiro Teste Silva',
                data_nascimento: '1998-07-20',
                genero: 'M',
                cpf: null,
                email: testEmail,
                senha: 'minhaSenhaForte2026',
                telefone_whatsapp: '(11) 98888-2222',
                foto_perfil_url: '/uploads/alunos/foto-teste.jpg',
                consentimento_biometria_lgpd: 1
            })
        });
        assert.equal(cadRes.status, 201, 'Cadastro com dados válidos deve retornar 201');
        const cadBody = await cadRes.json();
        assert.equal(cadBody.success, true);
        assert.ok(cadBody.aluno_id > 0);
        assert.ok(cadBody.usuario_id > 0);
        assert.ok(cadBody.codigo_verificacao_dev);

        const codigoGerado = cadBody.codigo_verificacao_dev;

        // 5.3. Verifica integridade no banco de dados (tabelas relacionais)
        const [uaRows] = await pool.query('SELECT * FROM usuarios_alunos WHERE email = ?', [testEmail]);
        assert.equal(uaRows.length, 1);
        assert.equal(uaRows[0].status, 'pendente_verificacao');
        assert.equal(uaRows[0].email_verificado, 0);

        const [verifRows] = await pool.query('SELECT * FROM verificacoes_email WHERE usuario_id = ?', [uaRows[0].id]);
        assert.equal(verifRows.length, 1);
        assert.equal(verifRows[0].codigo_verificacao, codigoGerado);
        assert.equal(verifRows[0].verificado, 0);

        // 5.4. Tentativa de validação com código incorreto deve falhar (HTTP 400)
        const wrongCodeRes = await fetch(`${baseUrl}/api/auth/verificar-email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: testEmail, codigo: '999999' })
        });
        assert.equal(wrongCodeRes.status, 400);

        // 5.5. Validação com código correto ativa o usuário e gera sessão
        const verifyOkRes = await fetch(`${baseUrl}/api/auth/verificar-email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: testEmail, codigo: codigoGerado })
        });
        assert.equal(verifyOkRes.status, 200);
        const verifyOkBody = await verifyOkRes.json();
        assert.equal(verifyOkBody.success, true);
        assert.ok(verifyOkBody.token, 'Deve retornar token JWT válido ao ativar');

        // Confirma ativação no banco
        const [uaActive] = await pool.query('SELECT * FROM usuarios_alunos WHERE email = ?', [testEmail]);
        assert.equal(uaActive[0].status, 'ativo');
        assert.equal(uaActive[0].email_verificado, 1);

        // 5.6. Login do aluno cadastrado registra auditoria (tentativas_login) e sessão (sessoes_usuarios)
        const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: testEmail, senha: 'minhaSenhaForte2026' })
        });
        assert.equal(loginRes.status, 200);
        const loginBody = await loginRes.json();
        assert.equal(loginBody.success, true);
        assert.equal(loginBody.user.cargo, 'aluno');

        // Verifica registro em sessoes_usuarios
        const [sessRows] = await pool.query('SELECT * FROM sessoes_usuarios WHERE usuario_id = ?', [uaActive[0].id]);
        assert.ok(sessRows.length >= 1, 'Deve possuir registro de sessão ativa');
        assert.ok(sessRows[0].token_hash.length === 64, 'Token hash deve ser SHA-256');

        // Verifica registro em tentativas_login
        const [tentRows] = await pool.query('SELECT * FROM tentativas_login WHERE email = ?', [testEmail]);
        assert.ok(tentRows.length >= 1, 'Tentativa de login deve ser auditada');
        assert.equal(tentRows[tentRows.length - 1].sucesso, 1);

        // 5.7. Fluxo de Esqueci a Senha e Redefinição
        const forgotRes = await fetch(`${baseUrl}/api/auth/esqueci-senha`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: testEmail })
        });
        assert.equal(forgotRes.status, 200);
        const forgotBody = await forgotRes.json();
        assert.ok(forgotBody.codigo_recuperacao_dev);

        const resetRes = await fetch(`${baseUrl}/api/auth/redefinir-senha`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: testEmail,
                codigo: forgotBody.codigo_recuperacao_dev,
                nova_senha: 'novaSenhaAlterada2026'
            })
        });
        assert.equal(resetRes.status, 200);

        // Login com a nova senha deve funcionar
        const loginNewRes = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: testEmail, senha: 'novaSenhaAlterada2026' })
        });
        assert.equal(loginNewRes.status, 200);

    } finally {
        server.close();
    }
});

test('Segurança da API: Rate Limiter bloqueia excesso de requisições (HTTP 429)', () => {
    const limiter = createRateLimiter({ windowMs: 60000, max: 2, message: 'Bloqueado por rate limit' });

    const runMiddleware = () => {
        let statusCode = 200;
        let jsonBody = null;
        let nextCalled = false;
        const req = { ip: '192.168.1.99', headers: {} };
        const res = {
            setHeader() { },
            status(code) { statusCode = code; return this; },
            json(payload) { jsonBody = payload; return this; }
        };
        limiter(req, res, () => { nextCalled = true; });
        return { statusCode, jsonBody, nextCalled };
    };

    assert.equal(runMiddleware().nextCalled, true);
    assert.equal(runMiddleware().nextCalled, true);
    const thirdAttempt = runMiddleware();
    assert.equal(thirdAttempt.nextCalled, false);
    assert.equal(thirdAttempt.statusCode, 429);
    assert.equal(thirdAttempt.jsonBody.error, 'Bloqueado por rate limit');
});

test('Serviço de E-mail: Geração e Envio de Códigos Transacionais', async () => {
    const emailService = require('../services/emailService');

    // Teste de e-mail de ativação
    const resVerif = await emailService.sendVerificationEmail('novo.atleta@exemplo.com', 'Lucas Santos', '123456');
    assert.equal(resVerif.success, true);

    // Teste de e-mail de recuperação de senha
    const resReset = await emailService.sendPasswordResetEmail('novo.atleta@exemplo.com', 'Lucas Santos', '654321');
    assert.equal(resReset.success, true);

    // Teste de sanitização HTML e construção de template de notificação
    const htmlSeguro = emailService.buildBrandedEmailHtml({
        badgeText: '<script>alert(1)</script>',
        titulo: 'Aviso <b>Importante</b>',
        saudacao: 'Olá, Lucas!',
        mensagem: 'Treino amanhã\nConfirmado!',
        detalhes: [{ label: 'Status', value: '<img src=x onerror=alert(1)>' }],
        ctaLabel: 'Abrir Portal',
        ctaUrl: 'javascript:alert(1)'
    });
    assert.equal(htmlSeguro.includes('<script>'), false);
    assert.equal(htmlSeguro.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
    assert.equal(htmlSeguro.includes('javascript:alert(1)'), false);
    assert.equal(htmlSeguro.includes('Treino amanhã<br>Confirmado!'), true);

    // Teste de envio de notificação individual e em lote
    const resNotif = await emailService.sendNotificationEmail({
        toEmail: 'atleta@exemplo.com',
        nomeDestinatario: 'Lucas Santos',
        titulo: 'Avaliação Atualizada',
        mensagem: 'Você atingiu 92% de aproveitamento.'
    });
    assert.equal(resNotif.success, true);

    const resInvalid = await emailService.sendNotificationEmail({
        toEmail: '',
        titulo: 'Teste',
        mensagem: 'Sem e-mail'
    });
    assert.equal(resInvalid.success, false);
    assert.equal(resInvalid.skipped, true);

    const resBulk = await emailService.sendBulkNotificationEmails([
        { email: 'a@exemplo.com', nome_completo: 'Aluno A' },
        { email: 'A@exemplo.com', nome_completo: 'Aluno A Duplicado' },
        { email: 'b@exemplo.com', nome_completo: 'Aluno B' },
        { email: '', nome_completo: 'Sem Email' }
    ], {
        titulo: 'Aviso Geral',
        mensagem: 'Comunicado de teste.'
    });
    assert.equal(resBulk.total_destinatarios, 2);
    assert.equal(resBulk.enviados, 2);
    assert.equal(resBulk.falhas, 0);
});

test('Serviço de WhatsApp (Baileys): Normalização, Status e Envio Seguro', async () => {
    const whatsappService = require('../services/whatsappService');

    assert.equal(whatsappService.normalizePhoneToDigits('(11) 98888-7777'), '5511988887777');
    assert.equal(whatsappService.normalizePhoneToDigits('5511988887777'), '5511988887777');
    assert.equal(whatsappService.normalizePhoneToDigits('12345'), null);

    const status = whatsappService.getStatus();
    assert.equal(status.status, 'disconnected');

    const skipRes = await whatsappService.sendTextMessage('(11) 98888-7777', 'Teste');
    assert.equal(skipRes.success, false);
    assert.equal(skipRes.skipped, true);

    const baileys = await whatsappService.loadBaileys();
    assert.equal(typeof baileys.default, 'function');
    assert.equal(typeof baileys.useMultiFileAuthState, 'function');
});

test('Configurações de Mensagens: Catálogo, Validação, Templates e Link do Portal', () => {
    const notificationConfigService = require('../services/notificationConfigService');

    const catalog = notificationConfigService.getCatalog();
    assert.equal(catalog.length, 13);
    assert.equal(catalog.some(ev => ev.key === 'conquista_desbloqueada'), true);

    const presets = notificationConfigService.getManualPresets();
    assert.ok(presets.length >= 7);
    assert.equal(presets.some(p => p.id === 'link_portal'), true);
    assert.equal(presets.some(p => p.id === 'parabens_conquista'), true);

    // Renderização com placeholder {link}
    const comPlaceholder = notificationConfigService.renderTemplate(
        'Olá {nome}! Valor: {valor}. Acesse {link}',
        { nome: 'Lucas', valor: 'R$ 120,00' },
        { includeLink: true, portalUrl: 'https://gestor.procombate.com/' }
    );
    assert.equal(comPlaceholder, 'Olá Lucas! Valor: R$ 120,00. Acesse https://gestor.procombate.com');

    // Renderização sem placeholder {link} mas com includeLink: true deve anexar no final
    const anexado = notificationConfigService.renderTemplate(
        'Olá {nome}! Pagamento aprovado.',
        { nome: 'Maria' },
        { includeLink: true, portalUrl: 'https://gestor.procombate.com' }
    );
    assert.equal(anexado.includes('https://gestor.procombate.com'), true);

    // Renderização com includeLink: false deve remover {link}
    const semLink = notificationConfigService.renderTemplate(
        'Olá {nome}! Veja aqui: {link}',
        { nome: 'Carlos' },
        { includeLink: false, portalUrl: 'https://gestor.procombate.com' }
    );
    assert.equal(semLink.includes('https://gestor.procombate.com'), false);
    assert.equal(semLink.includes('{link}'), false);

    // Validação deve rejeitar URL perigosa e ignorar chaves desconhecidas
    const normalized = notificationConfigService.validateAndNormalizeConfig({
        portal_url: 'javascript:alert(1)',
        incluir_link_padrao: false,
        admin_whatsapp: ' 11999998888 ',
        regras: {
            chave_inexistente: { aluno_whatsapp: true },
            avaliacao_graduacao: {
                aluno_whatsapp: false,
                aluno_email: true,
                incluir_link: false,
                mensagem_aluno: 'Custom {nome}'
            }
        }
    });
    assert.equal(normalized.portal_url, 'https://gestor.procombate.com');
    assert.equal(normalized.incluir_link_padrao, false);
    assert.equal(normalized.admin_whatsapp, '11999998888');
    assert.equal(normalized.regras.chave_inexistente, undefined);
    assert.equal(normalized.regras.avaliacao_graduacao.aluno_whatsapp, false);
    assert.equal(normalized.regras.avaliacao_graduacao.aluno_email, true);
    assert.equal(normalized.regras.avaliacao_graduacao.incluir_link, false);
    assert.equal(normalized.regras.avaliacao_graduacao.mensagem_aluno, 'Custom {nome}');
});

test('Log de Mensagens: Sanitização e Registro Não-Bloqueante', async () => {
    const messageLogService = require('../services/messageLogService');

    const sanitized = messageLogService.sanitizeLogPayload({
        canal: 'invalido',
        tipo: 'a'.repeat(100),
        destinatario: 'd'.repeat(250),
        assunto: 's'.repeat(250),
        status: 'desconhecido',
        erro_detalhe: 'e'.repeat(700),
        message_id: 'm'.repeat(250)
    });

    assert.equal(sanitized.canal, 'email');
    assert.equal(sanitized.status, 'erro');
    assert.equal(sanitized.tipo.length, 60);
    assert.equal(sanitized.destinatario.length, 180);
    assert.equal(sanitized.assunto.length, 200);
    assert.equal(sanitized.erro_detalhe.length, 500);
    assert.equal(sanitized.message_id.length, 180);

    // Registro não deve lançar exceção mesmo com banco local offline
    await messageLogService.recordLog({
        canal: 'whatsapp',
        tipo: 'teste',
        destinatario: '5511999998888',
        assunto: 'Teste não bloqueante',
        status: 'enviado'
    });

    // Metadados de paginação do histórico de envios
    const pag1 = messageLogService.buildPaginationMeta({ page: 1, limit: 15, total: 42 });
    assert.deepEqual(pag1, {
        page: 1,
        limit: 15,
        total: 42,
        total_pages: 3,
        offset: 0,
        has_prev: false,
        has_next: true,
        from: 1,
        to: 15
    });

    const pag2 = messageLogService.buildPaginationMeta({ page: 2, limit: 15, total: 42 });
    assert.equal(pag2.offset, 15);
    assert.equal(pag2.from, 16);
    assert.equal(pag2.to, 30);
    assert.equal(pag2.has_prev, true);
    assert.equal(pag2.has_next, true);

    const pagClamp = messageLogService.buildPaginationMeta({ page: 99, limit: 500, total: 42 });
    assert.equal(pagClamp.limit, 100);
    assert.equal(pagClamp.page, 1);
    assert.equal(pagClamp.total_pages, 1);
    assert.equal(pagClamp.from, 1);
    assert.equal(pagClamp.to, 42);

    const pagLowLimit = messageLogService.buildPaginationMeta({ page: -3, limit: 1, total: 0 });
    assert.deepEqual(pagLowLimit, {
        page: 1,
        limit: 5,
        total: 0,
        total_pages: 1,
        offset: 0,
        has_prev: false,
        has_next: false,
        from: 0,
        to: 0
    });
});

test('Painel do Aluno: Consulta Consolidada, Histórico de Medidas e Comparativo de Evolução', async () => {
    const painelRoutes = require('../routes/painelAluno');
    assert.ok(painelRoutes);

    // Consulta direta ao pool dos dados do painel do aluno 1
    const [aluno] = await pool.query('SELECT id, nome_completo, peso_kg, altura_cm FROM alunos WHERE id = 1');
    assert.ok(aluno.length > 0);
    assert.equal(aluno[0].id, 1);

    // Teste de cálculo de IMC
    const peso = parseFloat(aluno[0].peso_kg);
    const alturaM = parseInt(aluno[0].altura_cm, 10) / 100;
    const imc = parseFloat((peso / (alturaM * alturaM)).toFixed(1));
    assert.ok(imc > 15 && imc < 45);

    // Verifica se avisos e conquistas estão disponíveis
    const [avisos] = await pool.query('SELECT COUNT(*) AS total FROM avisos_campanhas WHERE ativo = 1');
    assert.ok(avisos[0].total >= 1);

    const [conquistas] = await pool.query('SELECT COUNT(*) AS total FROM conquistas');
    assert.ok(conquistas[0].total >= 1);

    // Verifica integridade do histórico físico e comparativo de evolução
    const [historico] = await pool.query(`
        SELECT id, peso_kg, altura_cm, imc, data_medicao
        FROM aluno_historico_medidas
        WHERE aluno_id = 1
        ORDER BY data_medicao ASC
    `);
    assert.ok(historico.length >= 2, 'Aluno 1 deve possuir pelo menos 2 registros no histórico para comparativo');

    // Verifica cálculo de delta entre primeira e última medição
    const primeira = historico[0];
    const ultima = historico[historico.length - 1];
    const deltaPeso = Number((parseFloat(ultima.peso_kg) - parseFloat(primeira.peso_kg)).toFixed(1));
    assert.ok(!isNaN(deltaPeso), 'Delta de peso deve ser numérico');

    // Verifica Prajied de Muay Thai da aluna 1 e ícone configurado
    const [gradMuayThai] = await pool.query(`
        SELECT ag.id, gn.nome AS nivel_nome, gn.cor_hex_primaria, gn.cor_hex_secundaria, gn.prajied_icone_url
        FROM aluno_graduacoes ag
        JOIN graduacoes_niveis gn ON gn.id = ag.graduacao_nivel_id
        JOIN modalidades m ON m.id = ag.modalidade_id
        WHERE ag.aluno_id = 1 AND ag.atual = 1 AND m.nome LIKE '%Muay%'
    `);
    assert.equal(gradMuayThai.length, 1, 'Aluno 1 deve ter uma graduação ativa de Muay Thai');
    assert.ok(gradMuayThai[0].cor_hex_primaria.startsWith('#'), 'Cor primária do Prajied deve ser HEX válido');
    assert.ok(gradMuayThai[0].cor_hex_secundaria.startsWith('#'), 'Cor secundária do Prajied deve ser HEX válido');
    assert.ok(gradMuayThai[0].prajied_icone_url.includes('prajied'), 'Graduação deve conter URL do ícone de Prajied');

    // Verifica regras de Avatar por Gênero e Customização de Tom de Pele e Cabelo
    const [alunaF] = await pool.query('SELECT genero, avatar_tom, avatar_cabelo FROM alunos WHERE id = 1');
    assert.equal(alunaF[0].genero, 'F', 'Aluno 1 deve ser do sexo feminino');
    assert.ok(['branca', 'negra'].includes(alunaF[0].avatar_tom || 'branca'));
    assert.ok(alunaF[0].avatar_cabelo.startsWith('cabelo-mulher-'), 'Aluna feminina deve usar cabelo feminino');

    const [alunoM] = await pool.query('SELECT genero, avatar_tom, avatar_cabelo FROM alunos WHERE id = 4');
    assert.equal(alunoM[0].genero, 'M', 'Aluno 4 deve ser do sexo masculino');
    assert.ok(['branca', 'negra'].includes(alunoM[0].avatar_tom || 'branca'));
    assert.ok(alunoM[0].avatar_cabelo.startsWith('cabelo-homem-'), 'Aluno masculino deve usar cabelo masculino');

    // Verifica integridade das Avaliações de Desempenho (Clinch-Sparring e Condicionamento)
    const [desempenhoRows] = await pool.query(`
        SELECT id, nota_clinch_sparring, nota_condicionamento, data_avaliacao
        FROM aluno_avaliacoes_desempenho
        WHERE aluno_id = 1
        ORDER BY data_avaliacao ASC
    `);
    assert.ok(desempenhoRows.length >= 2, 'Aluno 1 deve possuir registros de avaliação de desempenho');
    const firstDes = desempenhoRows[0];
    assert.ok(Number(firstDes.nota_clinch_sparring) >= 0 && Number(firstDes.nota_clinch_sparring) <= 10, 'Nota Clinch-Sparring deve estar entre 0 e 10');
    assert.ok(Number(firstDes.nota_condicionamento) >= 0 && Number(firstDes.nota_condicionamento) <= 10, 'Nota Condicionamento deve estar entre 0 e 10');
});

test('Wiki de Golpes & Movimentos: Cadastro, Passos Sequenciais, Fotos e Validações', async () => {
    // 1. Consulta golpes cadastrados na Wiki
    const [golpes] = await pool.query(`
        SELECT wg.id, wg.nome, wg.categoria, wg.nivel_dificuldade,
               COUNT(wgp.id) AS total_passos
        FROM wiki_golpes wg
        LEFT JOIN wiki_golpe_passos wgp ON wgp.golpe_id = wg.id
        WHERE wg.ativo = 1
        GROUP BY wg.id
    `);
    assert.ok(golpes.length >= 1, 'Deve haver ao menos 1 golpe cadastrado na Wiki');

    const primeiroGolpe = golpes[0];
    assert.ok(primeiroGolpe.nome.length > 0, 'O nome do golpe não pode ser vazio');
    assert.ok(primeiroGolpe.total_passos >= 1, 'O golpe deve possuir ao menos 1 passo de execução');

    // 2. Consulta os passos do primeiro golpe
    const [passos] = await pool.query(`
        SELECT id, ordem, titulo, descricao, imagem_url
        FROM wiki_golpe_passos
        WHERE golpe_id = ?
        ORDER BY ordem ASC
    `, [primeiroGolpe.id]);

    assert.equal(passos.length, primeiroGolpe.total_passos, 'A quantidade de passos deve bater com a contagem');
    passos.forEach((passo, idx) => {
        assert.equal(passo.ordem, idx + 1, 'A ordem dos passos deve ser estritamente sequencial (1, 2, 3...)');
        assert.ok(passo.descricao && passo.descricao.trim().length > 0, 'A descrição de cada passo é obrigatória');
    });
});

test('Portal do Aluno: Currículo de Técnicas e Golpes Vinculados à Faixa Atual', async () => {
    // 1. Obtém graduação ativa da aluna 1 (Prajied Amarelo, nivel_id = 2)
    const [gradAtual] = await pool.query(`
        SELECT ag.graduacao_nivel_id, gn.nome AS nivel_nome
        FROM aluno_graduacoes ag
        JOIN graduacoes_niveis gn ON gn.id = ag.graduacao_nivel_id
        WHERE ag.aluno_id = 1 AND ag.atual = 1
        LIMIT 1
    `);
    assert.ok(gradAtual.length > 0, 'Aluno 1 deve possuir uma graduação ativa');
    const nivelId = gradAtual[0].graduacao_nivel_id;

    // 2. Consulta os golpes vinculados a esse nível via graduacao_nivel_golpes
    const [golpesFaixa] = await pool.query(`
        SELECT wg.id, wg.nome, wg.categoria, wg.nivel_dificuldade, wg.imagem_capa,
               COUNT(wgp.id) AS total_passos
        FROM graduacao_nivel_golpes gng
        JOIN wiki_golpes wg ON wg.id = gng.golpe_id
        LEFT JOIN wiki_golpe_passos wgp ON wgp.golpe_id = wg.id
        WHERE gng.graduacao_nivel_id = ?
        GROUP BY wg.id
        ORDER BY wg.categoria ASC, wg.nome ASC
    `, [nivelId]);

    assert.ok(golpesFaixa.length > 0, `Nível ${nivelId} (${gradAtual[0].nivel_nome}) deve possuir ao menos 1 técnica vinculada`);
    golpesFaixa.forEach(g => {
        assert.ok(g.nome && g.nome.length > 0, 'Técnica vinculada deve possuir nome');
        assert.ok(g.categoria && g.categoria.length > 0, 'Técnica vinculada deve possuir categoria');
    });

    // 3. Verifica diferenciação explícita entre Faixa Atual e Faixas Anteriores
    const [faixasProgresso] = await pool.query(`
        SELECT gn.id AS nivel_id, gn.nome AS nivel_nome, gn.ordem_hierarquica,
               (gn.id = ?) AS is_atual
        FROM graduacoes_niveis gn
        WHERE gn.modalidade_id = 1 AND gn.ordem_hierarquica <= 2
        ORDER BY gn.ordem_hierarquica DESC
    `, [nivelId]);

    assert.ok(faixasProgresso.length >= 2, 'Deve haver graduação atual e ao menos uma anterior para o aluno');
    const faixaAtualItem = faixasProgresso.find(f => f.is_atual === 1);
    const faixaAnteriorItem = faixasProgresso.find(f => f.is_atual === 0);

    assert.ok(faixaAtualItem, 'Deve identificar explicitamente a faixa atual');
    assert.ok(faixaAnteriorItem, 'Deve identificar explicitamente a faixa anterior');
    assert.ok(faixaAtualItem.ordem_hierarquica > faixaAnteriorItem.ordem_hierarquica, 'Faixa atual deve ter ordem superior à anterior');
});

test('Portal do Aluno SPA: Arquitetura de Visão Dinâmica (Dashboard vs Wiki) sem recarregamento', async () => {
    const fs = require('fs');
    const path = require('path');

    // 1. Verifica marcação HTML das duas views SPA
    const htmlPath = path.join(__dirname, '..', 'public', 'painel-aluno.html');
    const htmlContent = fs.readFileSync(htmlPath, 'utf8');

    assert.ok(htmlContent.includes('id="spa-view-dashboard"'), 'HTML deve conter o container da visão Dashboard (#spa-view-dashboard)');
    assert.ok(htmlContent.includes('id="spa-view-wiki"'), 'HTML deve conter o container da visão Wiki (#spa-view-wiki)');
    assert.ok(htmlContent.includes('switchView(\'dashboard\')'), 'HTML deve possuir gatilho de retorno para o Dashboard via switchView');
    assert.ok(htmlContent.includes('switchView(\'wiki\')'), 'HTML deve possuir gatilho de abertura da Wiki via switchView');
    assert.ok(htmlContent.includes('id="wiki-spa-belts-tabs"'), 'HTML da Wiki SPA deve conter as abas de seleção de faixas');
    assert.ok(htmlContent.includes('id="wiki-spa-cards-grid"'), 'HTML da Wiki SPA deve conter a grade de cards');

    // 2. Verifica script JS com funções de controle e sanitização
    const jsPath = path.join(__dirname, '..', 'public', 'js', 'painel-aluno.js');
    const jsContent = fs.readFileSync(jsPath, 'utf8');

    assert.ok(jsContent.includes('switchView(viewName'), 'JS deve conter a função switchView');
    assert.ok(jsContent.includes('renderWikiSpaView()'), 'JS deve conter a função renderWikiSpaView');
    assert.ok(jsContent.includes('renderWikiSpaBeltTabs()'), 'JS deve conter a função renderWikiSpaBeltTabs');
    assert.ok(jsContent.includes('obterGolpesWikiSpa()'), 'JS deve conter a função de filtragem obterGolpesWikiSpa');
    assert.ok(jsContent.includes('renderWikiSpaGrid()'), 'JS deve conter a função de renderização renderWikiSpaGrid');
    assert.ok(jsContent.includes('wiki-spa-expanded'), 'JS deve expandir o grid com a classe wiki-spa-expanded');
    assert.ok(jsContent.includes('escapeHtml('), 'JS deve sanitizar saídas com escapeHtml');
    assert.ok(jsContent.includes('sanitizeUrl('), 'JS deve sanitizar URLs com sanitizeUrl');

    // 3. Verifica estilos CSS para suporte a expansão e transição
    const cssPath = path.join(__dirname, '..', 'public', 'css', 'painel-aluno.css');
    const cssContent = fs.readFileSync(cssPath, 'utf8');

    assert.ok(cssContent.includes('.dashboard-shell.wiki-spa-expanded'), 'CSS deve definir expansão sem a coluna direita para a Wiki');
    assert.ok(cssContent.includes('.spa-view'), 'CSS deve definir a classe base .spa-view com animação de fade');
});

test('Portal do Aluno Gamificação: Fogo de Frequência (Streak), Prontidão de Faixa e Recompensas do Avatar', async () => {
    // 1. Testa cálculo da régua semanal dos 7 dias e persistência na base
    const [semanaRow] = await pool.query('SELECT YEARWEEK(CURDATE(), 1) as cur_yw');
    assert.ok(semanaRow[0]?.cur_yw, 'MySQL deve calcular semana do ano com YEARWEEK');

    const [checkinsAluno1] = await pool.query(`
        SELECT COUNT(*) as total_geral FROM checkins WHERE aluno_id = 1 AND status = 'aprovado'
    `);
    const totalCheckins = checkinsAluno1[0]?.total_geral || 0;
    assert.ok(totalCheckins >= 30, 'Aluno 1 deve possuir histórico de check-ins aprovados');

    // 2. Testa persistência e cálculo de prontidão de técnicas (aluno_golpes_progresso)
    // Marca golpe 2 como dominado e golpe 4 como em_treino
    await pool.query(`
        INSERT INTO aluno_golpes_progresso (aluno_id, golpe_id, status)
        VALUES (1, 2, 'dominado'), (1, 4, 'em_treino')
        ON DUPLICATE KEY UPDATE status = VALUES(status)
    `);

    const [progressoRows] = await pool.query(`
        SELECT golpe_id, status FROM aluno_golpes_progresso WHERE aluno_id = 1 AND golpe_id IN (2, 4)
    `);
    const golpe2 = progressoRows.find(p => p.golpe_id === 2);
    const golpe4 = progressoRows.find(p => p.golpe_id === 4);
    assert.equal(golpe2?.status, 'dominado', 'Golpe 2 deve estar gravado como dominado');
    assert.equal(golpe4?.status, 'em_treino', 'Golpe 4 deve estar gravado como em_treino');

    // 3. Testa regras de desbloqueio de Luvas e Títulos do Lutador
    const [alunoRow] = await pool.query('SELECT avatar_luva, titulo_ativo FROM alunos WHERE id = 1');
    assert.ok(alunoRow[0], 'Registro do aluno deve existir');
    assert.ok('avatar_luva' in alunoRow[0], 'Coluna avatar_luva deve existir na tabela alunos');
    assert.ok('titulo_ativo' in alunoRow[0], 'Coluna titulo_ativo deve existir na tabela alunos');

    // 4. Testa elementos HTML e seletores de UI dos 3 novos recursos
    const htmlPath = path.join(__dirname, '..', 'public', 'painel-aluno.html');
    const htmlContent = fs.readFileSync(htmlPath, 'utf8');

    assert.ok(htmlContent.includes('streak-hero-card'), 'HTML deve conter card de Fogo de Frequência');
    assert.ok(htmlContent.includes('weekly-streak-ruler'), 'HTML deve conter régua semanal dos 7 dias');
    assert.ok(htmlContent.includes('next-rank-card'), 'HTML deve conter card de Próxima Graduação');
    assert.ok(!htmlContent.includes('readiness-hero-card'), 'Card readiness-hero-card deve ter sido retirado no desktop');
    assert.ok(!htmlContent.includes('activity-growth-card'), 'Card activity-growth-card deve ter sido retirado no desktop');
    assert.ok(htmlContent.includes('gloves-options-grid'), 'HTML deve conter grid de opções de luvas no modal');
    assert.ok(htmlContent.includes('titles-options-grid'), 'HTML deve conter grid de opções de títulos no modal');
    assert.ok(htmlContent.includes('header-athlete-title'), 'HTML deve conter exibição do título de honra no cabeçalho');

    // 5. Testa regras CSS correspondentes
    const cssPath = path.join(__dirname, '..', 'public', 'css', 'painel-aluno.css');
    const cssContent = fs.readFileSync(cssPath, 'utf8');

    assert.ok(cssContent.includes('.engagement-hero-grid'), 'CSS deve definir grid de engajamento');
    assert.ok(cssContent.includes('.streak-flame-badge'), 'CSS deve definir badge de fogo do streak');
    assert.ok(cssContent.includes('.weekly-streak-ruler'), 'CSS deve definir régua horizontal dos 7 dias');
    assert.ok(cssContent.includes('.readiness-target-marker'), 'CSS deve definir marcador de meta da prontidão');
    assert.ok(cssContent.includes('.btn-golpe-status-toggle'), 'CSS deve definir botão interativo de alternância de status de golpe');
    assert.ok(cssContent.includes('.glove-choice-card'), 'CSS deve definir card de seleção de luva');
    assert.ok(cssContent.includes('.title-choice-card'), 'CSS deve definir card de seleção de título');

    // 6. Testa script JS com métodos de gamificação
    const jsPath = path.join(__dirname, '..', 'public', 'js', 'painel-aluno.js');
    const jsContent = fs.readFileSync(jsPath, 'utf8');

    assert.ok(jsContent.includes('renderStreak('), 'JS deve implementar renderStreak');
    assert.ok(jsContent.includes('renderReadinessCard('), 'JS deve implementar renderReadinessCard');
    assert.ok(jsContent.includes('toggleProgressoGolpe('), 'JS deve implementar toggleProgressoGolpe');
    assert.ok(jsContent.includes('btn-golpe-status-toggle'), 'JS deve renderizar botão interativo no card de técnica');
});

// ============================================================================
// 9. TESTES DE EXAMES DE GRADUAÇÃO & GATEWAY DE PAGAMENTO ASAAS
// ============================================================================
test('Exames de Graduação & Gateway Asaas: Fluxo completo de criação de evento, detecção de alunos aptos, convites e liquidação', async () => {
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    const adminToken = jwt.sign(
        { id: 1, cargo: 'admin', nome: 'Mestre Administrador' },
        JWT_SECRET,
        { expiresIn: '1h' }
    );

    let eventoId = null;
    let conviteId = null;

    try {
        // 9.1. Criação de Evento de Exame de Graduação
        const criarEventoRes = await fetch(`${baseUrl}/api/exames/eventos`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${adminToken}`
            },
            body: JSON.stringify({
                titulo: 'Exame de Teste Automatizado 2026',
                modalidade_id: 1, // Muay Thai
                data_evento: '2026-12-20',
                horario_inicio: '10:00',
                data_limite_inscricao: '2026-12-18',
                taxa_inscricao: 175.00,
                local_evento: 'Tatame Principal - CT Kaizen',
                descricao: 'Orientações oficiais de exame para homologação e teste automatizado',
                status: 'aberto'
            })
        });

        assert.equal(criarEventoRes.status, 201, 'Criação de evento deve retornar HTTP 201');
        const criarEventoBody = await criarEventoRes.json();
        assert.equal(criarEventoBody.success, true);
        assert.ok(criarEventoBody.data && criarEventoBody.data.id, 'Deve retornar ID do evento criado');
        eventoId = criarEventoBody.data.id;

        // 9.2. Consulta de Alunos Aptos
        const aptosRes = await fetch(`${baseUrl}/api/exames/alunos-aptos?evento_id=${eventoId}&modalidade_id=1`, {
            headers: { 'Authorization': `Bearer ${adminToken}` }
        });
        assert.equal(aptosRes.status, 200, 'Consulta de aptos deve retornar 200');
        const aptosBody = await aptosRes.json();
        assert.equal(aptosBody.success, true);
        assert.ok(Array.isArray(aptosBody.data), 'Deve retornar array de alunos aptos');
        assert.ok(aptosBody.data.length > 0, 'Deve identificar alunos aptos na modalidade');

        const alunoApto = aptosBody.data[0];
        assert.ok(alunoApto.aluno_id > 0, 'Aluno deve ter ID');
        assert.ok(alunoApto.graduacao_pretendida_id > 0, 'Aluno deve ter faixa pretendida calculada');
        assert.ok(alunoApto.percentual_avaliacao >= 70, 'Percentual deve atender o critério de aptidão');

        // 9.3. Envio de Convite para o Aluno Apto
        const convidarRes = await fetch(`${baseUrl}/api/exames/eventos/${eventoId}/convidar`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${adminToken}`
            },
            body: JSON.stringify({
                alunos: [{
                    aluno_id: alunoApto.aluno_id,
                    modalidade_id: alunoApto.modalidade_id,
                    graduacao_atual_id: alunoApto.graduacao_atual_id,
                    graduacao_pretendida_id: alunoApto.graduacao_pretendida_id,
                    percentual_avaliacao: alunoApto.percentual_avaliacao,
                    apto_motivo: alunoApto.apto_motivo
                }]
            })
        });

        assert.equal(convidarRes.status, 201, 'Envio de convites deve retornar 201');
        const convidarBody = await convidarRes.json();
        assert.equal(convidarBody.success, true);
        assert.equal(convidarBody.convites_enviados, 1);

        // 9.4. Consulta do Aluno no Portal do Aluno (/api/aluno/meus-exames)
        const meusExamesRes = await fetch(`${baseUrl}/api/aluno/meus-exames?aluno_id=${alunoApto.aluno_id}`);
        assert.equal(meusExamesRes.status, 200, 'Consulta de exames do aluno deve retornar 200');
        const meusExamesBody = await meusExamesRes.json();
        assert.equal(meusExamesBody.success, true);
        const conviteRecebido = meusExamesBody.data.find(c => c.evento_id === eventoId);
        assert.ok(conviteRecebido, 'Convite deve constar na lista de exames do atleta');
        assert.equal(conviteRecebido.convite_status, 'convidado');
        conviteId = conviteRecebido.convite_id;

        // 9.5. Aceite do Convite e Geração de Cobrança Asaas (PIX)
        const aceitarRes = await fetch(`${baseUrl}/api/aluno/exames/${conviteId}/aceitar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                aluno_id: alunoApto.aluno_id,
                billing_type: 'PIX'
            })
        });
        assert.equal(aceitarRes.status, 200, 'Aceite do convite deve retornar 200');
        const aceitarBody = await aceitarRes.json();
        assert.equal(aceitarBody.success, true);
        assert.ok(aceitarBody.cobranca, 'Deve retornar objeto da cobrança Asaas');
        assert.ok(aceitarBody.cobranca.asaas_payment_id, 'Deve conter payment_id do Asaas');
        assert.ok(aceitarBody.cobranca.asaas_pix_qrcode || aceitarBody.cobranca.asaas_pix_copia_cola, 'Deve conter QR Code PIX ou Copia e Cola');

        const paymentId = aceitarBody.cobranca.asaas_payment_id;

        // 9.6. Simulação do Webhook de Confirmação de Pagamento do Asaas
        const webhookRes = await fetch(`${baseUrl}/api/exames/webhook-asaas`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                event: 'PAYMENT_RECEIVED',
                payment: {
                    id: paymentId,
                    customer: 'cus_mock123',
                    value: 175.00,
                    netValue: 173.00,
                    billingType: 'PIX',
                    status: 'RECEIVED',
                    externalReference: `convite_${conviteId}_aluno_${alunoApto.aluno_id}`
                }
            })
        });
        assert.equal(webhookRes.status, 200, 'Webhook Asaas deve responder 200');
        const webhookBody = await webhookRes.json();
        assert.equal(webhookBody.success, true);

        // 9.7. Valida se no banco o status virou 'pago'
        const [rowsConvite] = await pool.query(
            'SELECT status, data_pagamento FROM evento_graduacao_convites WHERE id = ?',
            [conviteId]
        );
        assert.equal(rowsConvite.length, 1);
        assert.equal(rowsConvite[0].status, 'pago', 'Status do convite deve estar quitado como pago');
        assert.ok(rowsConvite[0].data_pagamento, 'Data de pagamento deve estar preenchida');

    } finally {
        // Limpeza dos dados criados durante o teste
        if (conviteId) {
            await pool.query('DELETE FROM evento_graduacao_convites WHERE id = ?', [conviteId]).catch(() => { });
        }
        if (eventoId) {
            await pool.query('DELETE FROM eventos_graduacao WHERE id = ?', [eventoId]).catch(() => { });
        }
        server.close();
    }
});

test('Plano do Aluno, Gestão de Atraso e Pagamento Asaas (PIX / Baixa Manual do Administrador)', async () => {
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    let faturaId = null;

    try {
        // 1. Gera token de autenticação de administrador
        const adminToken = jwt.sign(
            { id: 1, cargo: 'admin', nome: 'Admin Master' },
            JWT_SECRET,
            { expiresIn: '1h', algorithm: 'HS256' }
        );

        // 2. Cria uma fatura de teste vencida para o Aluno 1
        const [matRows] = await pool.query('SELECT id FROM matriculas WHERE aluno_id = 1 AND status = "ativa" LIMIT 1');
        assert.ok(matRows.length > 0, 'Aluno 1 deve possuir matrícula ativa');
        const matriculaId = matRows[0].id;

        const [insertFat] = await pool.query(`
            INSERT INTO faturas (matricula_id, aluno_id, competencia, valor_original, data_vencimento, status)
            VALUES (?, 1, '2026-09', 199.90, '2026-09-10', 'pendente')
        `, [matriculaId]);
        faturaId = insertFat.insertId;

        // 3. Testa consulta do Painel do Aluno (/api/aluno/meu-painel)
        const painelRes = await fetch(`${baseUrl}/api/aluno/meu-painel?aluno_id=1`);
        assert.equal(painelRes.status, 200);
        const painelBody = await painelRes.json();
        assert.ok(painelBody.plano, 'Deve retornar dados do plano do aluno');
        assert.equal(painelBody.plano.has_atraso, true, 'Deve identificar atraso financeiro devido à fatura de 09/2026');
        assert.equal(painelBody.plano.status_financeiro, 'atrasado');
        assert.ok(painelBody.plano.total_atrasadas >= 1);
        assert.ok(painelBody.plano.fatura_aberta, 'Deve apontar a fatura em aberto');

        // 4. Testa geração de cobrança PIX Asaas pelo Aluno (/api/aluno/faturas/:id/gerar-asaas)
        const gerarRes = await fetch(`${baseUrl}/api/aluno/faturas/${faturaId}/gerar-asaas`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ aluno_id: 1 })
        });
        assert.equal(gerarRes.status, 200);
        const gerarBody = await gerarRes.json();
        assert.equal(gerarBody.success, true);
        assert.ok(gerarBody.data.asaas_payment_id, 'Deve conter ID de cobrança Asaas');
        assert.ok(gerarBody.data.asaas_pix_copia_cola, 'Deve conter Pix Copia e Cola');

        // 5. Testa simulação / verificação de pagamento via Asaas
        const verifyRes = await fetch(`${baseUrl}/api/aluno/faturas/${faturaId}/verificar-asaas`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ aluno_id: 1, simular_confirmacao: true })
        });
        assert.equal(verifyRes.status, 200);
        const verifyBody = await verifyRes.json();
        assert.equal(verifyBody.success, true);
        assert.equal(verifyBody.pago, true);

        // Valida no banco se a fatura foi quitada
        const [fatBanco] = await pool.query('SELECT status, data_pagamento, metodo_pagamento FROM faturas WHERE id = ?', [faturaId]);
        assert.equal(fatBanco[0].status, 'pago');
        assert.equal(fatBanco[0].metodo_pagamento, 'pix');
        assert.ok(fatBanco[0].data_pagamento);

        // 6. Testa Baixa Manual pelo Administrador (/api/faturas/:id/pagar)
        // Cria uma segunda fatura para testar baixa manual no balcão em dinheiro
        const [insertFat2] = await pool.query(`
            INSERT INTO faturas (matricula_id, aluno_id, competencia, valor_original, data_vencimento, status)
            VALUES (?, 1, '2026-08', 199.90, '2026-08-10', 'pendente')
        `, [matriculaId]);
        const faturaId2 = insertFat2.insertId;

        const manualRes = await fetch(`${baseUrl}/api/faturas/${faturaId2}/pagar`, {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${adminToken}`
            },
            body: JSON.stringify({
                metodo_pagamento: 'dinheiro',
                valor_pago: 199.90,
                observacoes: 'Recebido em espécie na recepção'
            })
        });
        assert.equal(manualRes.status, 200);
        const manualBody = await manualRes.json();
        assert.equal(manualBody.success, true);

        const [fatBanco2] = await pool.query('SELECT status, metodo_pagamento, asaas_status FROM faturas WHERE id = ?', [faturaId2]);
        assert.equal(fatBanco2[0].status, 'pago');
        assert.equal(fatBanco2[0].metodo_pagamento, 'dinheiro');
        assert.equal(fatBanco2[0].asaas_status, 'RECEIVED_MANUALLY');

        // Limpeza da segunda fatura
        await pool.query('DELETE FROM faturas WHERE id = ?', [faturaId2]);

    } finally {
        if (faturaId) {
            await pool.query('DELETE FROM faturas WHERE id = ?', [faturaId]).catch(() => { });
        }
        server.close();
    }
});

// ============================================================================
// 11. HISTÓRICO FINANCEIRO UNIFICADO: FATURAS E GRADUAÇÕES (ASAAS + MANUAL)
// ============================================================================
test('Portal do Aluno: Histórico Financeiro Unificado (Mensalidades + Graduações, Asaas e Manual Balcão)', async () => {
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    let faturaManualId = null;
    let faturaAsaasId = null;

    try {
        const [matRows] = await pool.query('SELECT id FROM matriculas WHERE aluno_id = 1 AND status = "ativa" LIMIT 1');
        assert.ok(matRows.length > 0, 'Aluno 1 deve possuir matrícula ativa');
        const matriculaId = matRows[0].id;

        // 1. Cria Fatura Manual Quitada no Balcão em Dinheiro
        const [resMan] = await pool.query(`
            INSERT INTO faturas (matricula_id, aluno_id, competencia, valor_original, valor_pago, data_vencimento, data_pagamento, status, metodo_pagamento, asaas_status)
            VALUES (?, 1, '2026-07', 150.00, 150.00, '2026-07-10', '2026-07-09', 'pago', 'dinheiro', 'RECEIVED_MANUALLY')
        `, [matriculaId]);
        faturaManualId = resMan.insertId;

        // 2. Cria Fatura Aberta Futura Gerada no Gateway Asaas
        const [resAsaas] = await pool.query(`
            INSERT INTO faturas (matricula_id, aluno_id, competencia, valor_original, data_vencimento, status, metodo_pagamento, asaas_payment_id, asaas_status)
            VALUES (?, 1, '2027-01', 180.00, DATE_ADD(CURDATE(), INTERVAL 15 DAY), 'pendente', 'pix', 'pay_asaas_teste_123', 'PENDING')
        `, [matriculaId]);
        faturaAsaasId = resAsaas.insertId;

        // 3. Consulta Endpoint Unificado de Histórico Financeiro
        const resHistorico = await fetch(`${baseUrl}/api/aluno/historico-financeiro?aluno_id=1`);
        assert.equal(resHistorico.status, 200);
        const data = await resHistorico.json();

        assert.equal(data.success, true);
        assert.ok(data.resumo, 'Deve retornar objeto resumo');
        assert.ok(data.resumo.total_pago >= 150.00, 'Total pago deve contabilizar a fatura manual quitada');
        assert.ok(data.resumo.total_pendente >= 180.00, 'Total pendente deve contabilizar a fatura Asaas pendente');
        assert.ok(data.resumo.qtd_total >= 2);
        assert.ok(Array.isArray(data.itens), 'Deve retornar lista de itens');

        // 4. Valida se a fatura manual foi classificada corretamente
        const itemManual = data.itens.find(i => i.fatura_id === faturaManualId);
        assert.ok(itemManual, 'Fatura manual deve constar no histórico');
        assert.equal(itemManual.tipo, 'mensalidade');
        assert.equal(itemManual.origem_pagamento, 'manual');
        assert.equal(itemManual.origem_label, 'Manual / Balcão');
        assert.equal(itemManual.status, 'pago');
        assert.equal(itemManual.status_label, 'Pago');

        // 5. Valida se a fatura Asaas foi classificada com origem Asaas
        const itemAsaas = data.itens.find(i => i.fatura_id === faturaAsaasId);
        assert.ok(itemAsaas, 'Fatura Asaas deve constar no histórico');
        assert.equal(itemAsaas.tipo, 'mensalidade');
        assert.equal(itemAsaas.origem_pagamento, 'asaas');
        assert.equal(itemAsaas.origem_label, 'Pagamento Online');
        assert.equal(itemAsaas.status, 'pendente');

    } finally {
        if (faturaManualId) {
            await pool.query('DELETE FROM faturas WHERE id = ?', [faturaManualId]).catch(() => { });
        }
        if (faturaAsaasId) {
            await pool.query('DELETE FROM faturas WHERE id = ?', [faturaAsaasId]).catch(() => { });
        }
        server.close();
    }
});

// ============================================================================
// 12. AVALIAÇÕES TÉCNICAS (CLINCH, SOCOS, CHUTES, POSTURA) - ADMIN & PORTAL
// ============================================================================
test('Avaliações Técnicas do Professor (Clinch, Socos, Chutes, Postura) e Exibição no Painel do Aluno', async () => {
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    let avaliacaoId = null;

    try {
        const profToken = jwt.sign(
            { id: 1, cargo: 'professor', nome: 'Mestre Anderson' },
            JWT_SECRET,
            { expiresIn: '1h', algorithm: 'HS256' }
        );

        // 1. Professor registra Avaliação Técnica RPG com 20 critérios (0 a 10)
        const rpgService = require('../services/rpgEvaluationService');
        const criteriosPayload = {};
        rpgService.RPG_CRITERIA.forEach((c) => {
            criteriosPayload[c.id] = 8;
        });

        const postRes = await fetch(`${baseUrl}/api/alunos/1/avaliacoes-desempenho`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${profToken}`
            },
            body: JSON.stringify({
                modelo_avaliacao: 'rpg',
                data_avaliacao: '2026-11-12',
                apto_sparring: true,
                criterios: criteriosPayload,
                observacoes_instrutor: 'Excelente base e evolução nos 5 pilares RPG'
            })
        });

        assert.equal(postRes.status, 201);
        const postData = await postRes.json();
        assert.equal(postData.success, true);
        assert.ok(postData.data.id, 'Deve retornar o ID da avaliação criada');
        avaliacaoId = postData.data.id;

        assert.equal(postData.data.score_total, 80);
        assert.equal(postData.data.rank_combate, 'A');
        assert.equal(postData.data.pilares.inteligencia, 16);

        // 2. Consulta Meu Painel e valida que a avaliação RPG aparece consolidada
        const painelRes = await fetch(`${baseUrl}/api/aluno/meu-painel?aluno_id=1`);
        assert.equal(painelRes.status, 200);
        const painelData = await painelRes.json();

        assert.equal(painelData.success, true);
        assert.ok(painelData.avaliacao_rpg?.atual, 'Deve retornar objeto avaliacao_rpg.atual');
        assert.equal(painelData.avaliacao_rpg.atual.score_total, 80);
        assert.equal(painelData.avaliacao_rpg.atual.rank_combate, 'A');

    } finally {
        if (avaliacaoId) {
            await pool.query('DELETE FROM aluno_avaliacoes_desempenho WHERE id = ?', [avaliacaoId]).catch(() => { });
        }
        server.close();
    }
});

// ============================================================================
// 13. GESTÃO DE ALUNOS: REDEFINIÇÃO DE SENHA, SOFT DELETE E LIXEIRA DE CADASTROS
// ============================================================================
test('Gestão de Alunos: Redefinição de Senha, Soft Delete, Lixeira e Exclusão Permanente', async () => {
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    let alunoCriadoId = null;
    let alunoTrashId = null;

    try {
        const adminToken = jwt.sign(
            { id: 1, cargo: 'admin', nome: 'Admin Master' },
            JWT_SECRET,
            { expiresIn: '1h', algorithm: 'HS256' }
        );

        // 1. Cria aluno temporário completo com registros associados
        const [alunoIns] = await pool.query(`
            INSERT INTO alunos (nome_completo, cpf, data_nascimento, genero, email, telefone_whatsapp, status)
            VALUES ('Aluno Teste Exclusao', '99988877700', '1995-05-10', 'M', 'aluno.delete.test@exemplo.com', '11988887777', 'ativo')
        `);
        alunoCriadoId = alunoIns.insertId;

        // Cria usuário de login
        const defaultHash = await bcrypt.hash('SenhaAntiga@123', 10);
        await pool.query(`
            INSERT INTO usuarios_alunos (aluno_id, email, senha_hash, status, email_verificado)
            VALUES (?, 'aluno.delete.test@exemplo.com', ?, 'ativo', 1)
        `, [alunoCriadoId, defaultHash]);

        // Cria matrícula e fatura vinculadas
        const [planos] = await pool.query('SELECT id FROM planos LIMIT 1');
        const planoId = planos[0].id;
        const [matIns] = await pool.query(`
            INSERT INTO matriculas (aluno_id, plano_id, data_inicio, data_fim, valor_acordado, status)
            VALUES (?, ?, CURDATE(), DATE_ADD(CURDATE(), INTERVAL 1 MONTH), 199.90, 'ativa')
        `, [alunoCriadoId, planoId]);
        const matId = matIns.insertId;

        await pool.query(`
            INSERT INTO faturas (matricula_id, aluno_id, competencia, valor_original, data_vencimento, status)
            VALUES (?, ?, '2026-11', 199.90, CURDATE(), 'pendente')
        `, [matId, alunoCriadoId]);

        // 2. Testa Redefinição de Senha Administrativa (POST /api/alunos/:id/resetar-senha)
        const novaSenhaTeste = 'Kaizen@Forte2026';
        const resetRes = await fetch(`${baseUrl}/api/alunos/${alunoCriadoId}/resetar-senha`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${adminToken}`
            },
            body: JSON.stringify({ nova_senha: novaSenhaTeste })
        });

        assert.equal(resetRes.status, 200);
        const resetBody = await resetRes.json();
        assert.equal(resetBody.success, true);
        assert.equal(resetBody.nova_senha, novaSenhaTeste);

        // Valida que a nova senha foi persistida e valida com bcrypt
        const [userRows] = await pool.query('SELECT senha_hash FROM usuarios_alunos WHERE aluno_id = ?', [alunoCriadoId]);
        assert.ok(userRows.length > 0);
        const passwordMatches = await bcrypt.compare(novaSenhaTeste, userRows[0].senha_hash);
        assert.equal(passwordMatches, true, 'Nova senha deve ser autenticável com bcrypt');

        // 3. Testa Soft Delete (DELETE /api/alunos/:id -> move para a Lixeira)
        const softDeleteRes = await fetch(`${baseUrl}/api/alunos/${alunoCriadoId}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${adminToken}` }
        });

        assert.equal(softDeleteRes.status, 200);
        const softDeleteBody = await softDeleteRes.json();
        assert.equal(softDeleteBody.success, true);

        // Valida que deleted_at foi preenchido no banco
        const [alunoSoft] = await pool.query('SELECT id, deleted_at FROM alunos WHERE id = ?', [alunoCriadoId]);
        assert.ok(alunoSoft[0].deleted_at !== null, 'Campo deleted_at deve estar preenchido');

        // Valida que o aluno NÃO aparece mais na listagem principal de alunos
        const listRes = await fetch(`${baseUrl}/api/alunos?busca=Aluno%20Teste%20Exclusao`, {
            headers: { 'Authorization': `Bearer ${adminToken}` }
        });
        const listData = await listRes.json();
        assert.equal(listData.data.some(a => a.id === alunoCriadoId), false, 'Aluno na lixeira não deve aparecer na lista ativa');

        // 4. Testa Consulta da Lixeira (GET /api/alunos/lixeira)
        const lixeiraRes = await fetch(`${baseUrl}/api/alunos/lixeira`, {
            headers: { 'Authorization': `Bearer ${adminToken}` }
        });
        assert.equal(lixeiraRes.status, 200);
        const lixeiraData = await lixeiraRes.json();
        assert.equal(lixeiraData.success, true);
        assert.ok(lixeiraData.data.some(a => a.id === alunoCriadoId), 'Aluno deve constar na listagem da lixeira');

        // 5. Testa Restauração da Lixeira (POST /api/alunos/:id/restaurar)
        const restaurarRes = await fetch(`${baseUrl}/api/alunos/${alunoCriadoId}/restaurar`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${adminToken}` }
        });
        assert.equal(restaurarRes.status, 200);
        const restaurarData = await restaurarRes.json();
        assert.equal(restaurarData.success, true);

        // Valida que deleted_at voltou a ser NULL
        const [alunoRestaurado] = await pool.query('SELECT id, deleted_at FROM alunos WHERE id = ?', [alunoCriadoId]);
        assert.equal(alunoRestaurado[0].deleted_at, null, 'deleted_at deve voltar a ser NULL após restauração');

        // 6. Testa Exclusão Permanente (DELETE /api/alunos/:id/permanente)
        const permDeleteRes = await fetch(`${baseUrl}/api/alunos/${alunoCriadoId}/permanente`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${adminToken}` }
        });
        assert.equal(permDeleteRes.status, 200);
        const permDeleteData = await permDeleteRes.json();
        assert.equal(permDeleteData.success, true);

        // Valida que o aluno e seus registros dependentes foram completamente removidos (Hard Delete)
        const [checkAluno] = await pool.query('SELECT id FROM alunos WHERE id = ?', [alunoCriadoId]);
        assert.equal(checkAluno.length, 0, 'Registro do aluno deve ter sido removido do banco');

        const [checkMat] = await pool.query('SELECT id FROM matriculas WHERE aluno_id = ?', [alunoCriadoId]);
        assert.equal(checkMat.length, 0, 'Matrícula vinculada deve ter sido removida');

        const [checkFat] = await pool.query('SELECT id FROM faturas WHERE aluno_id = ?', [alunoCriadoId]);
        assert.equal(checkFat.length, 0, 'Fatura vinculada deve ter sido removida');

        alunoCriadoId = null; // Removido com sucesso

        // 7. Testa Esvaziamento da Lixeira (POST /api/alunos/lixeira/esvaziar)
        const [trashIns] = await pool.query(`
            INSERT INTO alunos (nome_completo, cpf, data_nascimento, genero, email, telefone_whatsapp, status, deleted_at)
            VALUES ('Aluno Lixeira Bulk', '88877766600', '1998-08-20', 'F', 'aluno.trash.bulk@exemplo.com', '11977776666', 'ativo', NOW())
        `);
        alunoTrashId = trashIns.insertId;

        const esvaziarRes = await fetch(`${baseUrl}/api/alunos/lixeira/esvaziar`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${adminToken}` }
        });
        assert.equal(esvaziarRes.status, 200);
        const esvaziarData = await esvaziarRes.json();
        assert.equal(esvaziarData.success, true);

        const [checkTrash] = await pool.query('SELECT id FROM alunos WHERE id = ?', [alunoTrashId]);
        assert.equal(checkTrash.length, 0, 'Aluno na lixeira deve ter sido excluído permanentemente pelo esvaziar');
        alunoTrashId = null;

    } finally {
        if (alunoCriadoId) {
            await pool.query('DELETE FROM faturas WHERE aluno_id = ?', [alunoCriadoId]).catch(() => { });
            await pool.query('DELETE FROM matriculas WHERE aluno_id = ?', [alunoCriadoId]).catch(() => { });
            await pool.query('DELETE FROM usuarios_alunos WHERE aluno_id = ?', [alunoCriadoId]).catch(() => { });
            await pool.query('DELETE FROM alunos WHERE id = ?', [alunoCriadoId]).catch(() => { });
        }
        if (alunoTrashId) {
            await pool.query('DELETE FROM alunos WHERE id = ?', [alunoTrashId]).catch(() => { });
        }
        server.close();
    }
});

// ============================================================================
// 14. PAINEL DO ALUNO: ALUNO NOVO SEM DADOS SINTÉTICOS OU FICTÍCIOS
// ============================================================================
test('Painel do Aluno: Aluno recém-cadastrado deve iniciar com a 1ª graduação e sem medidas/faturas fictícias', async () => {
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    let novoAlunoId = null;

    try {
        const adminToken = jwt.sign(
            { id: 1, email: 'admin@sistema.com', cargo: 'admin' },
            process.env.JWT_SECRET || 'jwt_secret_dev_123456',
            { expiresIn: '1h' }
        );

        // 1. Cadastra novo aluno via API sem especificar graduação manualmente
        const cadRes = await fetch(`${baseUrl}/api/alunos`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${adminToken}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                nome_completo: 'Atleta Iniciante Automatico',
                cpf: '11122233344',
                data_nascimento: '2000-01-01',
                genero: 'M',
                email: 'iniciante.auto@exemplo.com',
                senha: 'Senha@123',
                telefone_whatsapp: '11999998888',
                status: 'ativo'
            })
        });

        assert.equal(cadRes.status, 201, 'Cadastro deve retornar 201');
        const cadData = await cadRes.json();
        assert.equal(cadData.success, true);
        novoAlunoId = cadData.id;

        // 2. Consulta painel consolidado do novo aluno
        const resPainel = await fetch(`${baseUrl}/api/aluno/meu-painel?aluno_id=${novoAlunoId}`);
        assert.equal(resPainel.status, 200);
        const dataPainel = await resPainel.json();

        assert.equal(dataPainel.success, true);
        assert.equal(dataPainel.aluno.nome_completo, 'Atleta Iniciante Automatico');

        // Medidas devem ser estritamente nulas sem fallbacks artificiais
        assert.equal(dataPainel.aluno.medidas.peso_kg, null, 'Peso não deve inventar valor fictício');
        assert.equal(dataPainel.aluno.medidas.altura_cm, null, 'Altura não deve inventar valor fictício');
        assert.equal(dataPainel.aluno.medidas.torax_cm, null, 'Tórax não deve conter valor padrão fixo');
        assert.equal(dataPainel.aluno.medidas.cintura_cm, null, 'Cintura não deve conter valor padrão fixo');
        assert.equal(dataPainel.aluno.medidas.quadril_cm, null, 'Quadril não deve conter valor padrão fixo');
        assert.equal(dataPainel.aluno.medidas.imc, null, 'IMC não deve ser calculado com dados fictícios');
        assert.equal(dataPainel.aluno.medidas.imc_classificacao, 'Não aferido');
        assert.equal(dataPainel.aluno.medidas.dias_ultima_checagem, 'Sem aferição');
        assert.equal(dataPainel.aluno.medidas.shape_name, 'Aguardando Avaliação');

        // Situação de plano e financeira
        assert.equal(dataPainel.plano, null, 'Aluno sem matrícula não deve ter objeto de plano');

        // Todo atleta cadastrado já inicia com a primeira graduação
        assert.ok(dataPainel.graduacao.atual, 'Aluno deve iniciar com graduação inicial');
        assert.equal(dataPainel.graduacao.atual.nivel_nome, 'Prajied Branco (Iniciante)');
        assert.ok(dataPainel.graduacao.muay_thai, 'Deve vincular Prajied de Muay Thai');
        assert.equal(dataPainel.graduacao.muay_thai.ordem_hierarquica, 1);

        // Mas sem avaliação fake do professor
        assert.equal(dataPainel.graduacao.avaliacao, null, 'Aluno novo sem avaliação não deve ter pontuação ou aptidão fake');
        assert.equal(dataPainel.prontidao_exame.apto_exame, false, 'Aluno novo não deve estar apto para exame de imediato');
        assert.equal(dataPainel.prontidao_exame.percentual_prontidao, 0, 'Prontidão deve iniciar em 0%');
        assert.equal(dataPainel.frequencia.activity_growth.length, 0, 'Activity growth não deve conter semanas sintéticas simuladas');

        // 3. Professor lança avaliação técnica de graduação com 80% (Apto)
        const evalRes = await fetch(`${baseUrl}/api/alunos/${novoAlunoId}/avaliacoes-graduacao`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${adminToken}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                modalidade_id: 1,
                graduacao_nivel_id: dataPainel.graduacao.atual.nivel_id,
                itens_avaliados: [
                    { item: 'Base e postura', nota: 4 },
                    { item: 'Jab e Direto', nota: 4 },
                    { item: 'Low Kick', nota: 4 },
                    { item: 'Check', nota: 4 },
                    { item: 'Clinch', nota: 4 }
                ],
                observacoes: 'Excelente desempenho técnico'
            })
        });
        assert.equal(evalRes.status, 200);

        // 4. Consulta novamente o painel do atleta e verifica se o score de elegibilidade foi atualizado
        const resPainelPosEval = await fetch(`${baseUrl}/api/aluno/meu-painel?aluno_id=${novoAlunoId}`);
        assert.equal(resPainelPosEval.status, 200);
        const dataPosEval = await resPainelPosEval.json();

        assert.ok(dataPosEval.graduacao.avaliacao, 'Deve conter avaliação do professor após lançamento');
        assert.equal(dataPosEval.graduacao.avaliacao.percentual_obtido, 80, 'Score de elegibilidade deve refletir 80%');
        assert.ok(Array.isArray(dataPosEval.graduacao.avaliacoes) && dataPosEval.graduacao.avaliacoes.length === 1, 'Deve retornar lista de avaliações detalhadas de graduação');
        const avDetalhe = dataPosEval.graduacao.avaliacoes[0];
        assert.equal(avDetalhe.observacoes_professor, 'Excelente desempenho técnico');
        assert.equal(avDetalhe.total_pontos_obtidos, 20);
        assert.equal(avDetalhe.total_pontos_possiveis, 25);
        assert.equal(avDetalhe.apto, true);
        assert.equal(avDetalhe.itens_avaliados.length, 5);
        assert.deepEqual(avDetalhe.itens_avaliados[0], { item: 'Base e postura', nota: 4 });
        assert.deepEqual(avDetalhe.itens_avaliados[4], { item: 'Clinch', nota: 4 });
        assert.equal(dataPosEval.graduacao.avaliacao.apto, true, 'Deve estar apto com 80% (mínimo 70%)');

        // 5. Consulta histórico financeiro
        const resFin = await fetch(`${baseUrl}/api/aluno/historico-financeiro?aluno_id=${novoAlunoId}`);
        assert.equal(resFin.status, 200);
        const dataFin = await resFin.json();

        assert.equal(dataFin.success, true);
        assert.equal(dataFin.resumo.status_financeiro, 'sem_faturas');
        assert.equal(dataFin.resumo.total_pago, 0);
        assert.equal(dataFin.resumo.total_pendente, 0);
        assert.equal(dataFin.itens.length, 0, 'Aluno novo não deve ter faturas geradas');

    } finally {
        if (novoAlunoId) {
            await pool.query('DELETE FROM aluno_avaliacoes_graduacao WHERE aluno_id = ?', [novoAlunoId]).catch(() => { });
            await pool.query('DELETE FROM aluno_graduacoes WHERE aluno_id = ?', [novoAlunoId]).catch(() => { });
            await pool.query('DELETE FROM alunos WHERE id = ?', [novoAlunoId]).catch(() => { });
        }
        server.close();
    }
});

test('Exames de Graduação: Aluno elegível visualiza exame aberto com taxa e realiza inscrição gerando cobrança Asaas', async () => {
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    let alunoId = null;
    let eventoId = null;
    let conviteId = null;

    try {
        // 1. Cria evento de exame com data futura
        const [evIns] = await pool.query(`
            INSERT INTO eventos_graduacao (
                titulo, modalidade_id, data_evento, horario_inicio, data_limite_inscricao,
                local_evento, taxa_inscricao, descricao, status
            ) VALUES (
                'Exame Especial de Teste Convocacao', 1, DATE_ADD(CURDATE(), INTERVAL 15 DAY),
                '10:00:00', DATE_ADD(CURDATE(), INTERVAL 14 DAY),
                'Tatame Central - CT Kaizen', 125.00, 'Trazer luvas e uniforme oficial', 'aberto'
            )
        `);
        eventoId = evIns.insertId;

        // 2. Cria atleta de teste com 1ª graduação
        const [alunoIns] = await pool.query(`
            INSERT INTO alunos (nome_completo, cpf, data_nascimento, genero, email, telefone_whatsapp, status)
            VALUES ('Atleta Elegivel Exame', '12399988800', '1998-04-12', 'M', 'elegivel.exame@exemplo.com', '11977776666', 'ativo')
        `);
        alunoId = alunoIns.insertId;

        const [niveis] = await pool.query('SELECT id FROM graduacoes_niveis WHERE modalidade_id = 1 ORDER BY ordem_hierarquica ASC LIMIT 2');
        const nivelAtualId = niveis[0].id;

        await pool.query(`
            INSERT INTO aluno_graduacoes (aluno_id, modalidade_id, graduacao_nivel_id, data_graduacao, atual)
            VALUES (?, 1, ?, CURDATE(), 1)
        `, [alunoId, nivelAtualId]);

        // 3. Cadastra avaliação técnica deixando o atleta APTO (85%)
        await pool.query(`
            INSERT INTO aluno_avaliacoes_graduacao (
                aluno_id, modalidade_id, graduacao_nivel_id,
                professor_id, percentual_obtido, apto, data_avaliacao, itens_avaliados_json
            ) VALUES (?, 1, ?, 1, 85.00, 1, CURDATE(), '[]')
        `, [alunoId, nivelAtualId]);

        // 4. Consulta painel do atleta e valida dados enriquecidos do exame
        const resPainel = await fetch(`${baseUrl}/api/aluno/meu-painel?aluno_id=${alunoId}`);
        assert.equal(resPainel.status, 200);
        const dataPainel = await resPainel.json();

        assert.equal(dataPainel.success, true);
        assert.ok(dataPainel.graduacao.avaliacao.apto, 'Atleta deve estar apto/elegível');
        assert.ok(dataPainel.exame_proximo, 'Deve retornar o próximo exame aberto');
        assert.equal(dataPainel.exame_proximo.id, eventoId);
        assert.equal(Number(dataPainel.exame_proximo.taxa_inscricao), 125.00, 'Taxa do exame deve ser retornada');
        assert.equal(dataPainel.exame_proximo.local_evento, 'Tatame Central - CT Kaizen');

        // 5. Realiza a inscrição direta no exame pelo endpoint do atleta
        const resInscricao = await fetch(`${baseUrl}/api/aluno/exames/${eventoId}/inscrever`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ aluno_id: alunoId, billing_type: 'PIX' })
        });
        assert.equal(resInscricao.status, 200);
        const dataInscricao = await resInscricao.json();

        assert.equal(dataInscricao.success, true);
        assert.ok(dataInscricao.convite_id, 'Deve retornar o ID do convite gerado');
        conviteId = dataInscricao.convite_id;
        assert.ok(dataInscricao.cobranca, 'Deve conter os dados de cobrança');
        assert.ok(dataInscricao.cobranca.asaas_payment_id, 'Deve ter ID de pagamento Asaas gerado');
        assert.equal(Number(dataInscricao.cobranca.valor), 125.00);

        // 6. Consulta novamente o painel do atleta e verifica se o status foi atualizado para 'aceito'
        const resPainelPos = await fetch(`${baseUrl}/api/aluno/meu-painel?aluno_id=${alunoId}`);
        const dataPainelPos = await resPainelPos.json();

        assert.equal(dataPainelPos.exame_proximo.convite_status, 'aceito', 'Status do convite deve ser aceito');
        assert.equal(dataPainelPos.exame_proximo.convite_id, conviteId);

    } finally {
        if (conviteId) {
            await pool.query('DELETE FROM evento_graduacao_convites WHERE id = ?', [conviteId]).catch(() => { });
        }
        if (alunoId) {
            await pool.query('DELETE FROM aluno_avaliacoes_graduacao WHERE aluno_id = ?', [alunoId]).catch(() => { });
            await pool.query('DELETE FROM aluno_graduacoes WHERE aluno_id = ?', [alunoId]).catch(() => { });
            await pool.query('DELETE FROM alunos WHERE id = ?', [alunoId]).catch(() => { });
        }
        if (eventoId) {
            await pool.query('DELETE FROM eventos_graduacao WHERE id = ?', [eventoId]).catch(() => { });
        }
        server.close();
    }
});

test('Exames de Graduação: Aluno recusa exame (desistência) e Administrador pode reativar caso o aluno mude de ideia', async () => {
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    let alunoId = null;
    let eventoId = null;
    let conviteId = null;

    try {
        const adminToken = jwt.sign(
            { id: 1, cargo: 'admin', nome: 'Admin Master' },
            JWT_SECRET,
            { expiresIn: '1h', algorithm: 'HS256' }
        );

        // 1. Cria evento de exame
        const [evIns] = await pool.query(`
            INSERT INTO eventos_graduacao (
                titulo, modalidade_id, data_evento, horario_inicio,
                local_evento, taxa_inscricao, status
            ) VALUES (
                'Exame Teste Recusa e Reativacao', 1, DATE_ADD(CURDATE(), INTERVAL 20 DAY),
                '09:30:00', 'Tatame Kaizen', 110.00, 'aberto'
            )
        `);
        eventoId = evIns.insertId;

        // 2. Cria atleta
        const [alunoIns] = await pool.query(`
            INSERT INTO alunos (nome_completo, cpf, data_nascimento, genero, email, telefone_whatsapp, status)
            VALUES ('Atleta Desistente Teste', '45678912300', '1996-07-22', 'M', 'desistente.exame@exemplo.com', '11966665555', 'ativo')
        `);
        alunoId = alunoIns.insertId;

        const [niveis] = await pool.query('SELECT id FROM graduacoes_niveis WHERE modalidade_id = 1 ORDER BY ordem_hierarquica ASC LIMIT 2');
        const nivelAtualId = niveis[0].id;

        await pool.query(`
            INSERT INTO aluno_graduacoes (aluno_id, modalidade_id, graduacao_nivel_id, data_graduacao, atual)
            VALUES (?, 1, ?, CURDATE(), 1)
        `, [alunoId, nivelAtualId]);

        // 3. Aluno recusa o exame diretamente ("Não posso participar")
        const resRecusa = await fetch(`${baseUrl}/api/aluno/exames/${eventoId}/recusar-evento`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ aluno_id: alunoId, motivo: 'Viagem de trabalho inadiável' })
        });
        assert.equal(resRecusa.status, 200);
        const dataRecusa = await resRecusa.json();
        assert.equal(dataRecusa.success, true);

        // 4. Consulta painel do aluno e verifica status = 'recusado'
        const resPainel = await fetch(`${baseUrl}/api/aluno/meu-painel?aluno_id=${alunoId}`);
        const dataPainel = await resPainel.json();
        assert.equal(dataPainel.exame_proximo.convite_status, 'recusado', 'Status deve constar como recusado');
        conviteId = dataPainel.exame_proximo.convite_id;
        assert.ok(conviteId, 'Convite deve ter sido registrado');

        // 5. Administrador visualiza convite com status recusado e motivo
        const resEventoAdmin = await fetch(`${baseUrl}/api/exames/eventos/${eventoId}`, {
            headers: { 'Authorization': `Bearer ${adminToken}` }
        });
        assert.equal(resEventoAdmin.status, 200);
        const dataEventoAdmin = await resEventoAdmin.json();
        const conviteAdmin = dataEventoAdmin.data.convites.find(c => c.convite_id === conviteId);
        assert.ok(conviteAdmin, 'Convite deve constar na lista do admin');
        assert.equal(conviteAdmin.convite_status, 'recusado');
        assert.equal(conviteAdmin.motivo_recusa, 'Viagem de trabalho inadiável');

        // 6. Aluno mudou de ideia: Administrador reativa a inscrição
        const resReativar = await fetch(`${baseUrl}/api/exames/convites/${conviteId}/reativar`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${adminToken}`, 'Content-Type': 'application/json' }
        });
        assert.equal(resReativar.status, 200);
        const dataReativar = await resReativar.json();
        assert.equal(dataReativar.success, true);

        // 7. Consulta novamente o painel do atleta e valida que o status voltou para 'convidado'
        const resPainelPosReativar = await fetch(`${baseUrl}/api/aluno/meu-painel?aluno_id=${alunoId}`);
        const dataPainelPosReativar = await resPainelPosReativar.json();
        assert.equal(dataPainelPosReativar.exame_proximo.convite_status, 'convidado', 'Status deve voltar para convidado após reativação');

    } finally {
        if (conviteId) {
            await pool.query('DELETE FROM evento_graduacao_convites WHERE id = ?', [conviteId]).catch(() => { });
        }
        if (alunoId) {
            await pool.query('DELETE FROM aluno_graduacoes WHERE aluno_id = ?', [alunoId]).catch(() => { });
            await pool.query('DELETE FROM alunos WHERE id = ?', [alunoId]).catch(() => { });
        }
        if (eventoId) {
            await pool.query('DELETE FROM eventos_graduacao WHERE id = ?', [eventoId]).catch(() => { });
        }
        server.close();
    }
});

test('Pagamento por Cartão de Crédito: Validações de segurança e quitação de mensalidades e exames', async () => {
    const http = require('http');
    const app = require('../server');
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    let alunoId = null;
    let matriculaId = null;
    let faturaId = null;
    let eventoId = null;
    let conviteId = null;

    try {
        // 1. Cria aluno de teste
        const [alunoRes] = await pool.query(`
            INSERT INTO alunos (nome_completo, email, cpf, telefone_whatsapp, data_nascimento, status)
            VALUES (?, ?, ?, ?, '1998-05-15', 'ativo')
        `, [`Atleta Cartão Teste ${Date.now()}`, `cartao.${Date.now()}@teste.com`, '12345678901', '11988887777']);
        alunoId = alunoRes.insertId;

        // Cria matrícula ativa
        const [planRows] = await pool.query('SELECT id FROM planos LIMIT 1');
        const planoId = planRows.length > 0 ? planRows[0].id : 1;
        const [matRes] = await pool.query(`
            INSERT INTO matriculas (aluno_id, plano_id, data_inicio, valor_acordado, dia_vencimento, status)
            VALUES (?, ?, CURDATE(), 150.00, 10, 'ativa')
        `, [alunoId, planoId]);
        matriculaId = matRes.insertId;

        // 2. Cria fatura pendente
        const [fatRes] = await pool.query(`
            INSERT INTO faturas (matricula_id, aluno_id, competencia, valor_original, data_vencimento, status)
            VALUES (?, ?, '11/2026', 150.00, '2026-11-25', 'pendente')
        `, [matriculaId, alunoId]);
        faturaId = fatRes.insertId;

        // 3. Testa rejeição com dados de cartão incompletos/inválidos
        const resInvalido = await fetch(`${baseUrl}/api/aluno/faturas/${faturaId}/pagar-cartao`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                aluno_id: alunoId,
                numero_cartao: '123', // número inválido
                nome_impresso: 'TESTE',
                mes_validade: '12',
                ano_validade: '28',
                cvv: '12' // CVV muito curto
            })
        });
        assert.equal(resInvalido.status, 400, 'Deve rejeitar cartão com dados inválidos');

        // 4. Paga mensalidade com dados válidos de cartão
        const resValido = await fetch(`${baseUrl}/api/aluno/faturas/${faturaId}/pagar-cartao`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                aluno_id: alunoId,
                numero_cartao: '4111 1111 1111 1111',
                nome_impresso: 'ALUNO TESTE CARTAO',
                mes_validade: '12',
                ano_validade: '2028',
                cvv: '123',
                cpf_titular: '12345678901'
            })
        });
        assert.equal(resValido.status, 200, 'Pagamento com cartão válido deve ser aprovado');
        const dataValido = await resValido.json();
        assert.equal(dataValido.success, true);
        assert.equal(dataValido.pago, true);
        assert.equal(dataValido.detalhes.bandeira, 'VISA');
        assert.equal(dataValido.detalhes.ultimos4, '1111');

        // 5. Verifica se a fatura foi atualizada no banco
        const [faturasDb] = await pool.query('SELECT status, metodo_pagamento, valor_pago FROM faturas WHERE id = ?', [faturaId]);
        assert.equal(faturasDb[0].status, 'pago');
        assert.equal(faturasDb[0].metodo_pagamento, 'cartao_credito');
        assert.equal(Number(faturasDb[0].valor_pago), 150.00);

        // 6. Tenta pagar a mesma fatura de novo -> deve recusar pois já está paga
        const resDuplicado = await fetch(`${baseUrl}/api/aluno/faturas/${faturaId}/pagar-cartao`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                aluno_id: alunoId,
                numero_cartao: '4111 1111 1111 1111',
                nome_impresso: 'ALUNO TESTE CARTAO',
                mes_validade: '12',
                ano_validade: '2028',
                cvv: '123'
            })
        });
        assert.equal(resDuplicado.status, 400, 'Deve rejeitar fatura já quitada');

        // 7. Testa pagamento de exame de graduação com cartão
        const [modRows] = await pool.query('SELECT id FROM modalidades LIMIT 1');
        const modId = modRows.length > 0 ? modRows[0].id : 1;
        const [gradRows] = await pool.query('SELECT id FROM graduacoes_niveis WHERE modalidade_id = ? ORDER BY ordem_hierarquica LIMIT 2', [modId]);
        const gradAtualId = gradRows[0]?.id || 1;
        const gradPretId = gradRows[1]?.id || 2;

        const [evRes] = await pool.query(`
            INSERT INTO eventos_graduacao (titulo, modalidade_id, data_evento, taxa_inscricao, status)
            VALUES (?, ?, '2026-12-30', 175.00, 'aberto')
        `, [`Exame Cartao ${Date.now()}`, modId]);
        eventoId = evRes.insertId;

        const [convRes] = await pool.query(`
            INSERT INTO evento_graduacao_convites (evento_id, aluno_id, modalidade_id, graduacao_atual_id, graduacao_pretendida_id, valor, status)
            VALUES (?, ?, ?, ?, ?, 175.00, 'convidado')
        `, [eventoId, alunoId, modId, gradAtualId, gradPretId]);
        conviteId = convRes.insertId;

        const resCardExame = await fetch(`${baseUrl}/api/aluno/exames/${conviteId}/pagar-cartao`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                aluno_id: alunoId,
                numero_cartao: '5502 0999 8888 4444',
                nome_impresso: 'ALUNO TESTE EXAME',
                mes_validade: '08',
                ano_validade: '29',
                cvv: '999'
            })
        });
        assert.equal(resCardExame.status, 200, 'Taxa de exame paga com cartão deve ser aprovada');
        const dataCardExame = await resCardExame.json();
        assert.equal(dataCardExame.success, true);
        assert.equal(dataCardExame.pago, true);
        assert.equal(dataCardExame.detalhes.bandeira, 'MASTERCARD');
        assert.equal(dataCardExame.detalhes.ultimos4, '4444');

        // 8. Verifica atualização do convite no banco de dados
        const [conviteDb] = await pool.query('SELECT status, asaas_billing_type FROM evento_graduacao_convites WHERE id = ?', [conviteId]);
        assert.equal(conviteDb[0].status, 'pago');
        assert.equal(conviteDb[0].asaas_billing_type, 'CREDIT_CARD');

    } finally {
        if (conviteId) {
            await pool.query('DELETE FROM evento_graduacao_convites WHERE id = ?', [conviteId]).catch(() => { });
        }
        if (eventoId) {
            await pool.query('DELETE FROM eventos_graduacao WHERE id = ?', [eventoId]).catch(() => { });
        }
        if (faturaId) {
            await pool.query('DELETE FROM faturas WHERE id = ?', [faturaId]).catch(() => { });
        }
        if (matriculaId) {
            await pool.query('DELETE FROM matriculas WHERE id = ?', [matriculaId]).catch(() => { });
        }
        if (alunoId) {
            await pool.query('DELETE FROM alunos WHERE id = ?', [alunoId]).catch(() => { });
        }
        server.close();
    }
});

test('Deploy & PWA Mobile: Remoção de acessos rápidos de login, hardening e suporte Android/iOS', () => {
    const fs = require('fs');
    const path = require('path');

    const rootDir = path.join(__dirname, '..');
    const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
    const authJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'auth.js'), 'utf8');
    const painelHtml = fs.readFileSync(path.join(rootDir, 'public', 'painel-aluno.html'), 'utf8');
    const manifestPath = path.join(rootDir, 'public', 'manifest.json');
    const swPath = path.join(rootDir, 'public', 'sw.js');
    const appleIconPath = path.join(rootDir, 'public', 'assets', 'icons', 'apple-touch-icon.png');
    const icon192Path = path.join(rootDir, 'public', 'assets', 'icons', 'icon-192.png');
    const icon512Path = path.join(rootDir, 'public', 'assets', 'icons', 'icon-512.png');

    assert.equal(indexHtml.includes('data-quick-login'), false, 'Login não deve conter botões de acesso rápido');
    assert.equal(indexHtml.includes('Padrão: 123456'), false, 'Login não deve expor dica de senha padrão');
    assert.equal(authJs.includes('data-quick-login'), false, 'auth.js não deve manter listener de acesso rápido');
    assert.equal(authJs.includes('/aluno.html'), false, 'auth.js deve redirecionar aluno para /painel');

    assert.ok(fs.existsSync(manifestPath), 'manifest.json deve existir');
    assert.ok(fs.existsSync(swPath), 'sw.js deve existir');
    assert.ok(fs.existsSync(appleIconPath) && hasValidImageSignature(appleIconPath), 'apple-touch-icon.png válido deve existir');
    assert.ok(fs.existsSync(icon192Path) && hasValidImageSignature(icon192Path), 'icon-192.png válido deve existir');
    assert.ok(fs.existsSync(icon512Path) && hasValidImageSignature(icon512Path), 'icon-512.png válido deve existir');

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.start_url, '/painel');
    assert.equal(manifest.display, 'standalone');

    assert.ok(painelHtml.includes('apple-mobile-web-app-capable'), 'painel-aluno.html deve suportar iOS standalone');
    assert.ok(painelHtml.includes('rel="manifest" href="/manifest.json'), 'painel-aluno.html deve referenciar manifest.json');
    assert.ok(painelHtml.includes('viewport-fit=cover'), 'painel-aluno.html deve suportar safe-area viewport-fit=cover');
});

test('Domínio Financeiro: Regras de faturamento na competência após cancelamento ou plano pago ativo', async () => {
    const { calculateCompetenceInvoiceAmount } = require('../services/domainRules');
    const MatriculaService = require('../services/matriculaService');

    // 1. Fatura cancelada na competência NÃO bloqueia nova cobrança ao contratar outro plano
    const afterCancel = calculateCompetenceInvoiceAmount(180, [
        { id: 1, status: 'cancelado', valor_original: 150, valor_pago: null }
    ]);
    assert.equal(afterCancel.shouldCreate, true);
    assert.equal(afterCancel.amount, 180);
    assert.equal(afterCancel.reason, 'new_competence_invoice');

    // 2. Plano novo de mesmo valor ou menor com fatura já PAGA na competência não cobra em duplicidade
    const sameOrDowngradePaid = calculateCompetenceInvoiceAmount(150, [
        { id: 2, status: 'pago', valor_original: 180, valor_pago: 180 }
    ]);
    assert.equal(sameOrDowngradePaid.shouldCreate, false);
    assert.equal(sameOrDowngradePaid.reason, 'already_paid_in_competence');

    // 3. Plano novo mais caro com fatura já PAGA na competência gera apenas a diferença
    const upgradePaid = calculateCompetenceInvoiceAmount(250, [
        { id: 3, status: 'pago', valor_original: 180, valor_pago: 180 }
    ]);
    assert.equal(upgradePaid.shouldCreate, true);
    assert.equal(upgradePaid.amount, 70);
    assert.equal(upgradePaid.reason, 'upgrade_difference');

    // 4. Fatura pendente ou atrasada ativa evita duplicidade
    const openInvoice = calculateCompetenceInvoiceAmount(200, [
        { id: 4, status: 'atrasado', valor_original: 200, valor_pago: null }
    ]);
    assert.equal(openInvoice.shouldCreate, false);
    assert.equal(openInvoice.reason, 'existing_open_invoice');

    // 5. Teste transacional simulado: cancelar matrícula atrasada e contratar novo plano reativa aluno e gera nova fatura
    const queries = [];
    const mockConn = {
        async query(sql, params = []) {
            queries.push({ sql, params });
            if (sql.includes('SELECT id, aluno_id, status FROM matriculas WHERE id = ?')) {
                return [[{ id: 10, aluno_id: 5, status: 'ativa' }]];
            }
            if (sql.includes('SELECT id FROM matriculas WHERE aluno_id = ? AND status = \'ativa\'')) {
                return [[]];
            }
            if (sql.includes('SELECT valor_mensal FROM planos WHERE id = ?')) {
                return [[{ valor_mensal: 199.9 }]];
            }
            if (sql.includes('INSERT INTO matriculas')) {
                return [{ insertId: 11 }];
            }
            if (sql.includes('FROM faturas') && sql.includes("status != 'cancelado'")) {
                return [[]];
            }
            if (sql.includes('SELECT modalidade_id FROM planos_modalidades')) {
                return [[]];
            }
            return [{ affectedRows: 1 }];
        }
    };

    const cancelRes = await MatriculaService.cancelEnrollment(mockConn, {
        matriculaId: 10,
        motivo: 'Desistência antes do pagamento',
        cancelarFaturasAbertas: true
    });
    assert.equal(cancelRes.statusCode, 200);
    assert.ok(
        queries.some(q => q.sql.includes("status IN ('pendente', 'atrasado')") && q.sql.includes("status = 'cancelado'")),
        'Cancelamento deve cancelar tanto faturas pendentes quanto atrasadas'
    );

    const enrollRes = await MatriculaService.createEnrollmentWithInvoice(mockConn, {
        alunoId: 5,
        planoId: 2,
        diaVencimento: 10
    });
    assert.equal(enrollRes.matriculaId, 11);
    assert.ok(
        queries.some(q => q.sql.includes("UPDATE alunos SET status = 'ativo' WHERE id = ?")),
        'Nova matrícula deve reativar o status do aluno'
    );
    assert.ok(
        queries.some(q => q.sql.includes('INSERT INTO faturas')),
        'Nova matrícula após cancelamento deve gerar nova fatura pendente'
    );
});

test('Gateway Asaas: Extração estruturada de falhas e sanitização de dados sensíveis em logs', () => {
    const PaymentLogService = require('../services/paymentLogService');
    const asaasService = require('../services/asaasService');

    const err = asaasService.buildAsaasError(
        400,
        { errors: [{ code: 'invalid_cpfCnpj', description: 'O CPF/CNPJ informado é inválido.' }] },
        'Erro padrão',
        'criar_cliente'
    );
    const info = PaymentLogService.extractAsaasErrorInfo(err);
    assert.equal(info.httpStatus, 400);
    assert.equal(info.codigoErro, 'invalid_cpfCnpj');
    assert.equal(info.mensagemErro, 'O CPF/CNPJ informado é inválido.');

    const sanitized = JSON.parse(PaymentLogService.sanitizeDetails({
        access_token: 'secret_key',
        creditCard: { number: '4111111111111111', ccv: '999' },
        errors: [{ code: 'invalid_cpfCnpj', description: 'O CPF/CNPJ informado é inválido.' }]
    }));
    assert.equal(sanitized.access_token, '[REDACTED]');
    assert.equal(sanitized.creditCard, '[REDACTED]');
    assert.equal(sanitized.errors[0].code, 'invalid_cpfCnpj');
});

test('Conciliação de Pagamentos: Classificação Gateway vs Manual/Avulso e Referências Externas', () => {
    const rec = require('../services/paymentReconciliationService');

    // Mapeamento válido para ENUM metodo_pagamento da tabela faturas
    assert.equal(rec.mapAsaasBillingTypeToMetodo('CREDIT_CARD'), 'cartao_credito');
    assert.equal(rec.mapAsaasBillingTypeToMetodo('DEBIT_CARD'), 'cartao_debito');
    assert.equal(rec.mapAsaasBillingTypeToMetodo('BOLETO'), 'boleto');
    assert.equal(rec.mapAsaasBillingTypeToMetodo('PIX'), 'pix');
    assert.equal(rec.mapAsaasBillingTypeToMetodo('RECEIVED_IN_CASH'), 'dinheiro');
    assert.equal(rec.mapAsaasBillingTypeToMetodo('UNDEFINED'), 'pix');

    // Status online vs manual
    assert.equal(rec.isAsaasStatusPaidOnline('RECEIVED'), true);
    assert.equal(rec.isAsaasStatusPaidOnline('CONFIRMED'), true);
    assert.equal(rec.isAsaasStatusPaidOnline('RECEIVED_MANUALLY'), false);
    assert.equal(rec.isAsaasStatusPaidOnline('RECEIVED_IN_CASH'), false);
    assert.equal(rec.isAsaasStatusManual('RECEIVED_MANUALLY'), true);
    assert.equal(rec.isAsaasStatusManual('RECEIVED_IN_CASH'), true);

    // Extração segura de externalReference
    assert.deepEqual(rec.parseExternalReference('fatura_42_aluno_7'), { tipo: 'fatura', id: 42, alunoId: 7 });
    assert.deepEqual(rec.parseExternalReference('convite_19_aluno_3'), { tipo: 'convite', id: 19, alunoId: 3 });
    assert.equal(rec.parseExternalReference('invalid_ref'), null);

    // Classificação de exames: baixa manual antiga ambígua vs pagamento online real
    const exameLegacyManual = rec.classifyConvitePaymentOrigin({
        status: 'pago',
        asaas_payment_id: 'pay_123456',
        asaas_invoice_url: 'https://sandbox.asaas.com/i/pay_123456',
        asaas_billing_type: 'PIX',
        asaas_status: 'CONFIRMED'
    });
    assert.equal(exameLegacyManual.origem, 'manual');
    assert.equal(exameLegacyManual.badgeText, '✓ Pago (Manual)');

    const examePixOnline = rec.classifyConvitePaymentOrigin({
        status: 'pago',
        asaas_payment_id: 'pay_123456',
        asaas_billing_type: 'PIX',
        asaas_status: 'RECEIVED'
    });
    assert.equal(examePixOnline.origem, 'online');
    assert.equal(examePixOnline.badgeText, '✓ Pago (Online)');

    const exameCartaoOnline = rec.classifyConvitePaymentOrigin({
        status: 'pago',
        asaas_payment_id: 'pay_999',
        asaas_billing_type: 'CREDIT_CARD',
        asaas_status: 'CONFIRMED'
    });
    assert.equal(exameCartaoOnline.origem, 'online');

    const exameManualNovo = rec.classifyConvitePaymentOrigin({
        status: 'pago',
        asaas_payment_id: 'pay_123456',
        asaas_billing_type: 'MANUAL',
        asaas_status: 'RECEIVED_MANUALLY'
    });
    assert.equal(exameManualNovo.origem, 'manual');

    // Classificação de faturas: avulsa paga manualmente mesmo com pix/cartão vs gateway
    const faturaManualPix = rec.classifyFaturaPaymentOrigin({
        status: 'pago',
        metodo_pagamento: 'pix',
        asaas_payment_id: 'pay_fat_1',
        asaas_status: 'RECEIVED_MANUALLY'
    });
    assert.equal(faturaManualPix.origem, 'manual');

    const faturaOnlinePix = rec.classifyFaturaPaymentOrigin({
        status: 'pago',
        metodo_pagamento: 'pix',
        asaas_payment_id: 'pay_fat_2',
        asaas_status: 'RECEIVED'
    });
    assert.equal(faturaOnlinePix.origem, 'online');

    const faturaPagaComStatusAsaasPendente = rec.classifyFaturaPaymentOrigin({
        status: 'pago',
        metodo_pagamento: 'pix',
        asaas_payment_id: 'pay_fat_3',
        asaas_status: 'PENDING'
    });
    assert.equal(faturaPagaComStatusAsaasPendente.origem, 'manual');
});

test('Avaliação Técnica RPG (Muay Thai): 20 Critérios, Trava de Sparring, Ranks e Deltas', () => {
    const rpg = require('../services/rpgEvaluationService');

    assert.equal(rpg.RPG_PILLARS.length, 5);
    assert.equal(rpg.RPG_CRITERIA.length, 20);

    const sparringIds = rpg.RPG_CRITERIA.filter(c => c.isSparring).map(c => c.id);
    assert.deepEqual(sparringIds, [
        'controle_emocional_sparring',
        'controle_tecnica_sparring',
        'controle_forca_golpes'
    ]);

    // Sem apto_sparring definido deve falhar
    const missingSpar = rpg.evaluateRpgPayload({ criterios: {} });
    assert.equal(missingSpar.valid, false);

    // Nota fora do intervalo 0..10 ou decimal deve falhar
    const baseAllTen = {};
    rpg.RPG_CRITERIA.forEach((c) => { baseAllTen[c.id] = 10; });
    const invalidDecimal = rpg.evaluateRpgPayload({
        apto_sparring: true,
        criterios: { ...baseAllTen, precisao: 8.5 }
    });
    assert.equal(invalidDecimal.valid, false);

    const invalidAboveMax = rpg.evaluateRpgPayload({
        apto_sparring: true,
        criterios: { ...baseAllTen, precisao: 11 }
    });
    assert.equal(invalidAboveMax.valid, false);

    // Regra de trava: apto_sparring = false limita [SPARRING] ao máximo 6
    const lockedRes = rpg.evaluateRpgPayload({
        apto_sparring: false,
        data_avaliacao: '2026-11-21',
        criterios: baseAllTen,
        observacoes_instrutor: 'Focar em guarda antes do sparring livre.'
    });
    assert.equal(lockedRes.valid, true);
    assert.equal(lockedRes.data.trava_sparring_aplicada, true);
    assert.equal(lockedRes.data.criterios.controle_emocional_sparring, 6);
    assert.equal(lockedRes.data.criterios.controle_tecnica_sparring, 6);
    assert.equal(lockedRes.data.criterios.controle_forca_golpes, 6);
    assert.equal(lockedRes.data.score_inteligencia, 18);
    assert.equal(lockedRes.data.score_destreza, 18);
    assert.equal(lockedRes.data.score_agilidade, 20);
    assert.equal(lockedRes.data.score_forca, 18);
    assert.equal(lockedRes.data.score_vitalidade, 20);
    assert.equal(lockedRes.data.score_total, 94);
    assert.equal(lockedRes.data.rank_combate, 'S');

    // Faixas oficiais de Rank
    assert.equal(rpg.classifyRpgRank(0).codigo, 'D');
    assert.equal(rpg.classifyRpgRank(25).codigo, 'D');
    assert.equal(rpg.classifyRpgRank(26).codigo, 'C');
    assert.equal(rpg.classifyRpgRank(50).codigo, 'C');
    assert.equal(rpg.classifyRpgRank(51).codigo, 'B');
    assert.equal(rpg.classifyRpgRank(75).codigo, 'B');
    assert.equal(rpg.classifyRpgRank(76).codigo, 'A');
    assert.equal(rpg.classifyRpgRank(90).codigo, 'A');
    assert.equal(rpg.classifyRpgRank(91).codigo, 'S');
    assert.equal(rpg.classifyRpgRank(100).codigo, 'S');

    // Cálculo de deltas evolutivos
    const curNorm = rpg.normalizeRpgRow({
        modelo_avaliacao: 'rpg',
        apto_sparring: 1,
        score_inteligencia: 16,
        score_destreza: 14,
        score_agilidade: 15,
        score_forca: 13,
        score_vitalidade: 17,
        score_total: 75,
        rank_combate: 'B',
        rank_titulo: 'Combatente'
    });
    const prevNorm = rpg.normalizeRpgRow({
        modelo_avaliacao: 'rpg',
        apto_sparring: 0,
        score_inteligencia: 14,
        score_destreza: 15,
        score_agilidade: 13,
        score_forca: 13,
        score_vitalidade: 14,
        score_total: 69,
        rank_combate: 'B',
        rank_titulo: 'Combatente'
    });
    const deltas = rpg.computeRpgDeltas(curNorm, prevNorm);
    assert.deepEqual(deltas, {
        score_total: 6,
        pilares: {
            inteligencia: 2,
            destreza: -1,
            agilidade: 2,
            forca: 0,
            vitalidade: 3
        }
    });
});

test('Gamificação Avançada RPG: Arquétipo, Insígnias, Foco de Evolução e Trava de Exame', () => {
    const rpg = require('../services/rpgEvaluationService');

    // 1. Arquétipo: Sem pontuação vs Equilíbrio vs Todos os 10 pares em ambas as ordens
    assert.equal(rpg.computeFighterArchetype({ inteligencia: 0, destreza: 0, agilidade: 0, forca: 0, vitalidade: 0 }, 0).titulo, 'Em Formação');

    const balanced = rpg.computeFighterArchetype({ inteligencia: 14, destreza: 15, agilidade: 16, forca: 15, vitalidade: 14 }, 74);
    assert.equal(balanced.titulo, 'Lutador Completo (All-Rounder)');
    assert.equal(balanced.equilibrado, true);

    const pairCases = [
        ['inteligencia', 'destreza', 'Estrategista Cirúrgico'],
        ['forca', 'vitalidade', 'Tanque de Pressão'],
        ['agilidade', 'destreza', 'Velocista / Francoatirador'],
        ['inteligencia', 'forca', 'Controlador de Clinch'],
        ['inteligencia', 'agilidade', 'Contra-Atacante Fantasma'],
        ['agilidade', 'vitalidade', 'Ritmo Incessante'],
        ['destreza', 'forca', 'Nocauteador Técnico'],
        ['destreza', 'vitalidade', 'Guerreiro Resiliente'],
        ['inteligencia', 'vitalidade', 'Mestre da Cadência'],
        ['agilidade', 'forca', 'Explosão Pura']
    ];

    for (const [p1, p2, expectedTitle] of pairCases) {
        const pillarsA = { inteligencia: 6, destreza: 6, agilidade: 6, forca: 6, vitalidade: 6, [p1]: 18, [p2]: 15 };
        const pillarsB = { inteligencia: 6, destreza: 6, agilidade: 6, forca: 6, vitalidade: 6, [p1]: 15, [p2]: 18 };
        assert.equal(rpg.computeFighterArchetype(pillarsA, 51).titulo, expectedTitle, `Ordem ${p1}>${p2}`);
        assert.equal(rpg.computeFighterArchetype(pillarsB, 51).titulo, expectedTitle, `Ordem ${p2}>${p1}`);
    }

    // 2. Insígnias: verificação individual e trava de sparring em "Parceiro de Confiança" (escala 0..10)
    const baseEight = {};
    rpg.RPG_CRITERIA.forEach((c) => { baseEight[c.id] = 8; });

    const onlyMuralha = rpg.computeRpgBadges({ ...baseEight, defesas: 10, manutencao_guarda_fadiga: 10 }, true);
    assert.equal(onlyMuralha.find(b => b.id === 'muralha').desbloqueada, true);
    assert.equal(onlyMuralha.filter(b => b.desbloqueada).length, 1);

    const partialClinch = rpg.computeRpgBadges({ ...baseEight, dominio_clinch_tatico: 10, saidas_clinch: 10, forca_isometrica_clinch: 9 }, true);
    assert.equal(partialClinch.find(b => b.id === 'rei_do_clinch').desbloqueada, false);

    const fullClinchAndSniper = rpg.computeRpgBadges({
        ...baseEight,
        dominio_clinch_tatico: 10, saidas_clinch: 10, forca_isometrica_clinch: 10,
        precisao: 10, contra_ataques: 10,
        resistencia_cardiovascular: 10, recuperacao_entre_rounds: 10,
        jogo_pernas_footwork: 10, tempo_reacao: 10,
        controle_forca_golpes: 10, controle_emocional_sparring: 10
    }, true);
    assert.equal(fullClinchAndSniper.find(b => b.id === 'rei_do_clinch').desbloqueada, true);
    assert.equal(fullClinchAndSniper.find(b => b.id === 'sniper').desbloqueada, true);
    assert.equal(fullClinchAndSniper.find(b => b.id === 'pulmao_de_aco').desbloqueada, true);
    assert.equal(fullClinchAndSniper.find(b => b.id === 'intocavel').desbloqueada, true);
    assert.equal(fullClinchAndSniper.find(b => b.id === 'parceiro_confianca').desbloqueada, true);

    const sparringLockedBadge = rpg.computeRpgBadges({ ...baseEight, controle_forca_golpes: 10, controle_emocional_sparring: 10 }, false);
    assert.equal(sparringLockedBadge.find(b => b.id === 'parceiro_confianca').desbloqueada, false);

    // 2b. Compatibilidade retroativa: registro legado (0..5 sem _escala_max) é convertido p/ 0..10 automaticamente
    const legacyFiveMap = {};
    rpg.RPG_CRITERIA.forEach((c) => { legacyFiveMap[c.id] = 5; });
    const legacyNormalized = rpg.normalizeRpgRow({
        modelo_avaliacao: 'rpg',
        apto_sparring: 1,
        score_inteligencia: 20,
        score_destreza: 20,
        score_agilidade: 20,
        score_forca: 20,
        score_vitalidade: 20,
        score_total: 100,
        rank_combate: 'S',
        criterios_json: JSON.stringify(legacyFiveMap)
    });
    assert.equal(legacyNormalized.criterios.defesas, 10);
    assert.equal(legacyNormalized.badges_desbloqueadas.length, 6);

    // Registro na escala nova (_escala_max: 10) com notas <= 5 NÃO deve ser multiplicado por 2
    const modernThreeMap = { _escala_max: 10 };
    rpg.RPG_CRITERIA.forEach((c) => { modernThreeMap[c.id] = 3; });
    const modernNormalized = rpg.normalizeRpgRow({
        modelo_avaliacao: 'rpg',
        apto_sparring: 1,
        score_inteligencia: 6,
        score_destreza: 6,
        score_agilidade: 6,
        score_forca: 6,
        score_vitalidade: 6,
        score_total: 30,
        rank_combate: 'C',
        criterios_json: JSON.stringify(modernThreeMap)
    });
    assert.equal(modernNormalized.criterios.defesas, 3);
    assert.equal(modernNormalized.criterios._escala_max, undefined);

    // 3. Foco de Evolução ("Missão Atual"): escolhe os 2 piores e desempata pelo pilar mais baixo
    const focusMap = {};
    rpg.RPG_CRITERIA.forEach((c) => { focusMap[c.id] = 8; });
    focusMap.contra_ataques = 4;        // inteligencia (pilar = 14)
    focusMap.saidas_clinch = 4;         // agilidade (pilar = 11)
    focusMap.potencia_impacto = 4;      // forca (pilar = 9)
    focusMap.explosao_combinacoes = 2;  // forca (pilar = 9)
    focusMap.forca_isometrica_clinch = 4;

    const focusPilares = { inteligencia: 14, destreza: 16, agilidade: 11, forca: 9, vitalidade: 16 };
    const focusRes = rpg.computeTrainingFocus(focusMap, focusPilares);
    assert.ok(focusRes);
    assert.equal(focusRes.criterios.length, 2);
    assert.equal(focusRes.criterios[0].id, 'explosao_combinacoes');
    assert.equal(focusRes.criterios[0].nota, 2);
    assert.equal(focusRes.criterios[1].pilar, 'forca'); // empate nota 4 quebrado pelo menor pilar (forca=9)
    assert.equal(focusRes.criterios[1].nota, 4);
    assert.ok(focusRes.mensagem.includes('Melhorar'));
    assert.ok(focusRes.mensagem.includes('/10'));

    // 4. Requisitos de Exame (Trava de Progressão)
    const noLock = rpg.evaluateExamProgressionLock(null, { id: 2, nome: 'Prajied Amarelo' });
    assert.equal(noLock.possui_requisitos_rpg, false);
    assert.equal(noLock.elegivel, true);

    const avalIncompleta = rpg.normalizeRpgRow({
        modelo_avaliacao: 'rpg',
        apto_sparring: 0,
        score_inteligencia: 11,
        score_destreza: 10,
        score_agilidade: 10,
        score_forca: 8,
        score_vitalidade: 9,
        score_total: 48,
        rank_combate: 'C',
        rank_titulo: 'Praticante'
    });
    const nextNivelComTrava = {
        id: 3,
        nome: 'Prajied Azul Claro',
        rpg_rank_minimo: 'B',
        rpg_pontuacao_minima_atributo: 10,
        rpg_exige_apto_sparring: 1
    };
    const lockFail = rpg.evaluateExamProgressionLock(avalIncompleta, nextNivelComTrava);
    assert.equal(lockFail.possui_requisitos_rpg, true);
    assert.equal(lockFail.elegivel, false);
    assert.ok(lockFail.progresso_pct > 0 && lockFail.progresso_pct < 100);
    assert.ok(lockFail.pendencias.some(p => p.includes('Rank B')));
    assert.ok(lockFail.pendencias.some(p => p.includes('Força: 8/10')));
    assert.ok(lockFail.pendencias.some(p => p.includes('Vitalidade: 9/10')));
    assert.ok(lockFail.pendencias.some(p => p.includes('Apto para Sparring')));

    const avalApta = rpg.normalizeRpgRow({
        modelo_avaliacao: 'rpg',
        apto_sparring: 1,
        score_inteligencia: 14,
        score_destreza: 13,
        score_agilidade: 12,
        score_forca: 11,
        score_vitalidade: 15,
        score_total: 65,
        rank_combate: 'B',
        rank_titulo: 'Combatente'
    });
    const lockPass = rpg.evaluateExamProgressionLock(avalApta, nextNivelComTrava);
    assert.equal(lockPass.elegivel, true);
    assert.equal(lockPass.progresso_pct, 100);
    assert.equal(lockPass.pendencias.length, 0);
});

test('Quadro de Missões e Missões Automáticas: Validação, Geração Automática e Limite de Aceite', () => {
    const missoes = require('../services/missoesService');

    // 1. Validação de payload do Quadro de Missões
    assert.equal(missoes.validateMissaoPayload({ titulo: 'Oi', descricao: 'Desc ok' }).valid, false);
    assert.equal(missoes.validateMissaoPayload({ titulo: 'Chute Circular', descricao: 'abc' }).valid, false);
    assert.equal(missoes.validateMissaoPayload({ titulo: 'Chute Circular', descricao: 'Treinar 100 chutes', dificuldade: 'insana' }).valid, false);
    assert.equal(missoes.validateMissaoPayload({ titulo: 'Chute Circular', descricao: 'Treinar 100 chutes', categoria: 'corrida' }).valid, false);
    assert.equal(missoes.validateMissaoPayload({ titulo: 'Chute Circular', descricao: 'Treinar 100 chutes', recompensa_xp: 99999 }).valid, false);

    const validMissao = missoes.validateMissaoPayload({
        titulo: '  100 Chutes no Saco  ',
        descricao: 'Manter a base firme e retorno imediato da guarda.',
        categoria: 'tecnica',
        dificuldade: 'dificil',
        pilar_foco: 'destreza',
        modalidade_id: '1',
        recompensa_xp: 120,
        recompensa_texto: 'Destaque da Semana',
        limite_vagas: 20,
        prazo_dias: 7,
        ativo: true
    });
    assert.equal(validMissao.valid, true);
    assert.equal(validMissao.data.titulo, '100 Chutes no Saco');
    assert.equal(validMissao.data.modalidade_id, 1);
    assert.equal(validMissao.data.recompensa_xp, 120);
    assert.equal(validMissao.data.ativo, 1);

    // 2. Geração de missões automáticas (com RPG + Frequência + Exame + Wiki e sem RPG)
    const semRpg = missoes.buildAutomaticMissions({
        avaliacaoRpg: null,
        streak: { total_semana: 2, meta_semana: 3, meta_atingida: false },
        prontidaoExame: { total_golpes: 10, golpes_dominados: 4, nivel_nome: 'Prajied Branco', apto_exame: false }
    });
    assert.equal(semRpg.length, 2);
    assert.equal(semRpg[0].tipo, 'frequencia_semanal');
    assert.equal(semRpg[1].tipo, 'curriculo_wiki');

    const comRpg = missoes.buildAutomaticMissions({
        avaliacaoRpg: {
            atual: {
                foco_evolucao: {
                    criterios: [
                        { id: 'saidas_clinch', nome: 'Saídas de clinch', pilar: 'agilidade', pilar_nome: 'Agilidade', pilar_cor: '#22c55e', nota: 1 },
                        { id: 'controle_distancia', nome: 'Controle de distância', pilar: 'inteligencia', pilar_nome: 'Inteligência', pilar_cor: '#38bdf8', nota: 2 }
                    ]
                }
            },
            requisitos_exame: {
                possui_requisitos_rpg: true,
                proxima_graduacao_nome: 'Prajied Amarelo',
                progresso_pct: 60,
                elegivel: false,
                pendencias: ['Rank B: faltam +5 pts']
            }
        },
        streak: { total_semana: 3, meta_semana: 3, meta_atingida: true },
        prontidaoExame: { total_golpes: 5, golpes_dominados: 5, nivel_nome: 'Prajied Branco', apto_exame: true }
    });
    assert.equal(comRpg.length, 5);
    assert.equal(comRpg[0].tipo, 'foco_rpg');
    assert.equal(comRpg[0].progresso_pct, 20);
    assert.equal(comRpg[2].status, 'concluida');
    assert.equal(comRpg[3].tipo, 'exame_graduacao');
    assert.equal(comRpg[4].status, 'concluida');

    // 3. Regras de aceite do Quadro do Professor
    const activeMissao = { id: 1, ativo: 1, limite_vagas: 2 };
    assert.equal(missoes.canStudentAcceptMission({ missao: { id: 1, ativo: 0 }, activeCount: 0 }).allowed, false);
    assert.equal(missoes.canStudentAcceptMission({ missao: activeMissao, activeCount: 0, currentEnrollment: { status: 'em_andamento' } }).allowed, false);
    assert.equal(missoes.canStudentAcceptMission({ missao: activeMissao, activeCount: 0, currentEnrollment: { status: 'aguardando_validacao' } }).allowed, false);
    assert.equal(missoes.canStudentAcceptMission({ missao: activeMissao, activeCount: 0, currentEnrollment: { status: 'concluida' } }).allowed, false);
    assert.equal(missoes.canStudentAcceptMission({ missao: activeMissao, activeCount: 3 }).allowed, false);
    assert.equal(missoes.canStudentAcceptMission({ missao: activeMissao, activeCount: 0, totalAceites: 2 }).allowed, false);
    assert.equal(missoes.canStudentAcceptMission({ missao: activeMissao, activeCount: 1, currentEnrollment: { status: 'cancelada' }, totalAceites: 1 }).allowed, true);
});

test('WhatsApp Persistência MySQL: Criptografia AES-256-GCM, Auth State e Backoff de Reconexão', async () => {
    const whatsappService = require('../services/whatsappService');
    const authStore = require('../services/whatsappAuthStore');
    const baileys = await whatsappService.loadBaileys();

    // 1. Criptografia AES-256-GCM e fallback seguro
    const payloadJson = JSON.stringify({ hello: 'world', num: 42 });
    const encrypted = authStore.encryptPayload(payloadJson, 'chave-super-secreta');
    assert.ok(encrypted.startsWith('enc:v1:'));
    assert.equal(authStore.decryptPayload(encrypted, 'chave-super-secreta'), payloadJson);
    assert.equal(authStore.decryptPayload(encrypted, 'chave-errada'), null);
    assert.equal(authStore.decryptPayload(payloadJson, 'chave-super-secreta'), payloadJson);
    assert.equal(authStore.encryptPayload(payloadJson, ''), payloadJson);

    // 2. Pool MySQL em memória simulando reinício entre deploys
    const dbRows = new Map();
    const mockPool = {
        async query(sql, params = []) {
            const normalized = String(sql).replace(/\s+/g, ' ').trim();
            if (normalized.startsWith('INSERT INTO whatsapp_auth_state')) {
                const [sid, key, val] = params;
                dbRows.set(`${sid}::${key}`, val);
                return [{ affectedRows: 1 }];
            }
            if (normalized.startsWith('SELECT 1 AS ok FROM whatsapp_auth_state')) {
                const [sid] = params;
                return [dbRows.has(`${sid}::creds`) ? [{ ok: 1 }] : []];
            }
            if (normalized.startsWith('SELECT data_value FROM whatsapp_auth_state')) {
                const [sid, key] = params;
                const val = dbRows.get(`${sid}::${key}`);
                return [val !== undefined ? [{ data_value: val }] : []];
            }
            if (normalized.startsWith('SELECT data_key, data_value FROM whatsapp_auth_state')) {
                const [sid, ...keys] = params;
                const found = [];
                for (const k of keys) {
                    const val = dbRows.get(`${sid}::${k}`);
                    if (val !== undefined) found.push({ data_key: k, data_value: val });
                }
                return [found];
            }
            if (normalized.startsWith('DELETE FROM whatsapp_auth_state WHERE session_id = ? AND data_key = ?')) {
                const [sid, key] = params;
                dbRows.delete(`${sid}::${key}`);
                return [{ affectedRows: 1 }];
            }
            if (normalized.startsWith('DELETE FROM whatsapp_auth_state WHERE session_id = ?')) {
                const [sid] = params;
                for (const k of Array.from(dbRows.keys())) {
                    if (k.startsWith(`${sid}::`)) dbRows.delete(k);
                }
                return [{ affectedRows: 1 }];
            }
            return [[]];
        }
    };

    const secret = 'segredo-jwt-ambiente';
    assert.equal(await authStore.hasSavedSession(mockPool), false);

    const firstBoot = await authStore.useMysqlAuthState(mockPool, { baileys, secret });
    assert.ok(Buffer.isBuffer(firstBoot.state.creds.noiseKey.private));
    const originalPrivHex = Buffer.from(firstBoot.state.creds.noiseKey.private).toString('hex');

    await firstBoot.saveCreds();
    assert.equal(await authStore.hasSavedSession(mockPool), true);
    assert.ok(String(dbRows.get('default::creds')).startsWith('enc:v1:'));

    await firstBoot.state.keys.set({
        'pre-key': { '1': { private: Buffer.from([1, 2, 3]), public: Buffer.from([4, 5, 6]) } },
        'app-state-sync-key': { 'k1': { keyData: Buffer.from([9, 8, 7]) } }
    });

    // Simula novo deploy / reinício carregando do MySQL em outra instância
    const secondBoot = await authStore.useMysqlAuthState(mockPool, { baileys, secret });
    assert.ok(Buffer.isBuffer(secondBoot.state.creds.noiseKey.private));
    assert.equal(Buffer.from(secondBoot.state.creds.noiseKey.private).toString('hex'), originalPrivHex);

    const preKeys = await secondBoot.state.keys.get('pre-key', ['1', '999']);
    assert.ok(Buffer.isBuffer(preKeys['1'].private));
    assert.equal(preKeys['1'].private.toString('hex'), '010203');
    assert.equal(preKeys['999'], null);

    const syncKeys = await secondBoot.state.keys.get('app-state-sync-key', ['k1']);
    assert.ok(syncKeys['k1']);
    assert.equal(Buffer.from(syncKeys['k1'].keyData).toString('hex'), '090807');

    // Remoção de chave específica e limpeza total no logout
    await secondBoot.state.keys.set({ 'pre-key': { '1': null } });
    const afterRemove = await secondBoot.state.keys.get('pre-key', ['1']);
    assert.equal(afterRemove['1'], null);

    await authStore.clearSavedSession(mockPool);
    assert.equal(await authStore.hasSavedSession(mockPool), false);

    // 3. Backoff de reconexão (erro transitório vs conflito 440)
    assert.equal(whatsappService.computeReconnectDelayMs(1), 2000);
    assert.equal(whatsappService.computeReconnectDelayMs(2), 4000);
    assert.equal(whatsappService.computeReconnectDelayMs(3), 8000);
    assert.equal(whatsappService.computeReconnectDelayMs(6), 60000);
    assert.equal(whatsappService.computeReconnectDelayMs(9), 60000);
    assert.equal(whatsappService.computeReconnectDelayMs(1, { isConflict: true }), 15000);
    assert.equal(whatsappService.computeReconnectDelayMs(2, { isConflict: true }), 30000);
    assert.equal(whatsappService.computeReconnectDelayMs(5, { isConflict: true }), 60000);
});

test('Regras de Domínio: Elegibilidade Unificada e Consistência de Exames de Graduação', () => {
    const examEligibilityService = require('../services/examEligibilityService');

    const niveis = [
        { id: 1, nome: 'Prajied Branco', ordem_hierarquica: 1, cor_hex_primaria: '#ffffff', cor_hex_secundaria: null, porcentagem_minima: 70 },
        { id: 2, nome: 'Prajied Amarelo', ordem_hierarquica: 3, cor_hex_primaria: '#eab308', cor_hex_secundaria: null, porcentagem_minima: 70 },
        { id: 3, nome: 'Prajied Amarelo e Branco', ordem_hierarquica: 5, cor_hex_primaria: '#eab308', cor_hex_secundaria: '#ffffff', porcentagem_minima: 70 },
        {
            id: 4,
            nome: 'Prajied Verde',
            ordem_hierarquica: 7,
            cor_hex_primaria: '#16a34a',
            cor_hex_secundaria: null,
            porcentagem_minima: 70,
            rpg_rank_minimo: 'A',
            rpg_pontuacao_minima_atributo: 12,
            rpg_exige_apto_sparring: 1
        }
    ];

    // 1. findNextLevel respeitando lacunas na ordem_hierarquica e retorno null no topo
    assert.equal(examEligibilityService.findNextLevel(niveis, 1)?.id, 2);
    assert.equal(examEligibilityService.findNextLevel(niveis, 3)?.id, 3);
    assert.equal(examEligibilityService.findNextLevel(niveis, 7), null);

    // 2. detectInviteBeltConflict identificando regressão, faixa já conquistada e alteração
    const conflitoRegressao = examEligibilityService.detectInviteBeltConflict({
        inviteAtualId: 2,
        invitePretendidaId: 2,
        invitePretendidaOrdem: 3,
        currentRealBelt: { nivel_id: 4, nome: 'Prajied Verde', ordem_hierarquica: 7 }
    });
    assert.equal(conflitoRegressao.divergente, true);
    assert.equal(conflitoRegressao.tipo, 'regressao');

    const conflitoConquistada = examEligibilityService.detectInviteBeltConflict({
        inviteAtualId: 2,
        invitePretendidaId: 3,
        invitePretendidaOrdem: 5,
        currentRealBelt: { nivel_id: 3, nome: 'Prajied Amarelo e Branco', ordem_hierarquica: 5 }
    });
    assert.equal(conflitoConquistada.divergente, true);
    assert.equal(conflitoConquistada.tipo, 'ja_conquistada');

    const conflitoAlterada = examEligibilityService.detectInviteBeltConflict({
        inviteAtualId: 1,
        invitePretendidaId: 3,
        invitePretendidaOrdem: 5,
        currentRealBelt: { nivel_id: 2, nome: 'Prajied Amarelo', ordem_hierarquica: 3 }
    });
    assert.equal(conflitoAlterada.divergente, true);
    assert.equal(conflitoAlterada.tipo, 'faixa_atual_alterada');

    const semConflito = examEligibilityService.detectInviteBeltConflict({
        inviteAtualId: 2,
        invitePretendidaId: 3,
        invitePretendidaOrdem: 5,
        currentRealBelt: { nivel_id: 2, nome: 'Prajied Amarelo', ordem_hierarquica: 3 }
    });
    assert.equal(semConflito.divergente, false);

    // 3. evaluateStudentExamEligibility com RPG sem trava
    const eligRpgOk = examEligibilityService.evaluateStudentExamEligibility({
        currentBelt: niveis[0],
        nextBelt: niveis[1],
        formalEval: null,
        rpgEval: {
            is_rpg: true,
            score_total: 82,
            rank_combate: 'A',
            apto_sparring: true,
            pilares: { inteligencia: 16, destreza: 17, agilidade: 16, forca: 16, vitalidade: 17 }
        },
        wikiProgress: null
    });
    assert.equal(eligRpgOk.apto, true);
    assert.equal(eligRpgOk.fonte, 'rpg');
    assert.equal(eligRpgOk.percentual, 82);

    // 4. evaluateStudentExamEligibility bloqueado por trava RPG (apto_sparring = false)
    const eligTrava = examEligibilityService.evaluateStudentExamEligibility({
        currentBelt: niveis[2],
        nextBelt: niveis[3],
        formalEval: { apto: 1, percentual_obtido: 90 },
        rpgEval: {
            is_rpg: true,
            score_total: 84,
            rank_combate: 'A',
            apto_sparring: false,
            pilares: { inteligencia: 17, destreza: 17, agilidade: 17, forca: 16, vitalidade: 17 }
        },
        wikiProgress: null
    });
    assert.equal(eligTrava.apto, false);
    assert.equal(eligTrava.fonte, 'trava_rpg');
    assert.ok(eligTrava.bloqueios.length > 0);

    // 5. evaluateStudentExamEligibility via avaliação formal, Wiki, sem avaliação e nível máximo
    const eligFormal = examEligibilityService.evaluateStudentExamEligibility({
        currentBelt: niveis[0],
        nextBelt: niveis[1],
        formalEval: { apto: 1, percentual_obtido: 85, professor_nome: 'Mestre' },
        rpgEval: null,
        wikiProgress: null
    });
    assert.equal(eligFormal.apto, true);
    assert.equal(eligFormal.fonte, 'avaliacao_graduacao');

    const eligWiki = examEligibilityService.evaluateStudentExamEligibility({
        currentBelt: niveis[0],
        nextBelt: niveis[1],
        formalEval: null,
        rpgEval: null,
        wikiProgress: { total_golpes: 10, golpes_dominados: 8 }
    });
    assert.equal(eligWiki.apto, true);
    assert.equal(eligWiki.fonte, 'wiki_golpes');
    assert.equal(eligWiki.percentual, 80);

    const eligSemAval = examEligibilityService.evaluateStudentExamEligibility({
        currentBelt: niveis[0],
        nextBelt: niveis[1],
        formalEval: null,
        rpgEval: null,
        wikiProgress: { total_golpes: 10, golpes_dominados: 0 }
    });
    assert.equal(eligSemAval.apto, false);
    assert.equal(eligSemAval.motivo, 'Sem avaliação registrada para a faixa atual');

    const eligMax = examEligibilityService.evaluateStudentExamEligibility({
        currentBelt: niveis[3],
        nextBelt: null
    });
    assert.equal(eligMax.apto, false);
    assert.equal(eligMax.fonte, 'nivel_maximo');
});

test('Regras de Domínio: Retrocesso de Graduação (Visão 360)', () => {
    const examEligibilityService = require('../services/examEligibilityService');

    const niveis = [
        { id: 1, nome: 'Prajied Branco', ordem_hierarquica: 1, cor_hex_primaria: '#ffffff', cor_hex_secundaria: null },
        { id: 2, nome: 'Prajied Amarelo', ordem_hierarquica: 3, cor_hex_primaria: '#eab308', cor_hex_secundaria: null },
        { id: 3, nome: 'Prajied Verde', ordem_hierarquica: 6, cor_hex_primaria: '#16a34a', cor_hex_secundaria: null }
    ];

    // 1. findPreviousLevel tolerando lacunas e retornando null na inicial
    assert.equal(examEligibilityService.findPreviousLevel(niveis, 6)?.id, 2);
    assert.equal(examEligibilityService.findPreviousLevel(niveis, 3)?.id, 1);
    assert.equal(examEligibilityService.findPreviousLevel(niveis, 1), null);

    // 2. Modo restore_history: remove promoção indevida e reativa a anterior
    const planRestore = examEligibilityService.resolveGraduationRollbackPlan({
        historyForModality: [
            { id: 10, graduacao_nivel_id: 1, nivel_nome: 'Prajied Branco', ordem_hierarquica: 1, atual: 0, data_graduacao: '2026-01-10' },
            { id: 15, graduacao_nivel_id: 2, nivel_nome: 'Prajied Amarelo', ordem_hierarquica: 3, atual: 1, data_graduacao: '2026-11-24', cor_hex_primaria: '#eab308' }
        ],
        levelsForModality: niveis
    });
    assert.equal(planRestore.allowed, true);
    assert.equal(planRestore.mode, 'restore_history');
    assert.equal(planRestore.deleteGradId, 15);
    assert.equal(planRestore.restoreGradId, 10);
    assert.equal(planRestore.toLevel.id, 1);

    // 3. Modo step_down_level: registro único acima da faixa inicial desce 1 faixa
    const planStepDown = examEligibilityService.resolveGraduationRollbackPlan({
        historyForModality: [
            { id: 22, graduacao_nivel_id: 3, nivel_nome: 'Prajied Verde', ordem_hierarquica: 6, atual: 1, data_graduacao: '2026-05-01' }
        ],
        levelsForModality: niveis
    });
    assert.equal(planStepDown.allowed, true);
    assert.equal(planStepDown.mode, 'step_down_level');
    assert.equal(planStepDown.updateGradId, 22);
    assert.equal(planStepDown.targetLevelId, 2);
    assert.equal(planStepDown.toLevel.nome, 'Prajied Amarelo');

    // 4. Bloqueado quando já está na graduação inicial sem histórico anterior
    const planBlocked = examEligibilityService.resolveGraduationRollbackPlan({
        historyForModality: [
            { id: 30, graduacao_nivel_id: 1, nivel_nome: 'Prajied Branco', ordem_hierarquica: 1, atual: 1, data_graduacao: '2026-01-01' }
        ],
        levelsForModality: niveis
    });
    assert.equal(planBlocked.allowed, false);
    assert.ok(planBlocked.error);
});

test('Regras de Domínio: Cadastro de Professores e Proteção de Administradores', () => {
    const fs = require('fs');
    const path = require('path');
    const equipeRoutes = require('../routes/equipe');

    // 1. Validação de payload na criação
    const okCreate = equipeRoutes.validateTeamMemberPayload({
        nome: 'Prof. Ricardo Silva',
        email: 'RICARDO@PROCOMBATE.COM',
        cargo: 'professor',
        telefone: '(75) 99999-1111',
        senha: 'SenhaForte123'
    }, { isCreate: true });
    assert.equal(okCreate.valid, true);
    assert.equal(okCreate.data.email, 'ricardo@procombate.com');
    assert.equal(okCreate.data.cargo, 'professor');

    const badEmail = equipeRoutes.validateTeamMemberPayload({
        nome: 'Prof',
        email: 'email-invalido',
        cargo: 'professor',
        senha: 'SenhaForte123'
    }, { isCreate: true });
    assert.equal(badEmail.valid, false);

    const shortPass = equipeRoutes.validateTeamMemberPayload({
        nome: 'Prof',
        email: 'ok@procombate.com',
        cargo: 'professor',
        senha: '123'
    }, { isCreate: true });
    assert.equal(shortPass.valid, false);

    const badRole = equipeRoutes.validateTeamMemberPayload({
        nome: 'Prof',
        email: 'ok@procombate.com',
        cargo: 'superadmin',
        senha: 'SenhaForte123'
    }, { isCreate: true });
    assert.equal(badRole.valid, false);

    // 2. Edição permite omitir nova senha
    const okEdit = equipeRoutes.validateTeamMemberPayload({
        nome: 'Prof. Ricardo Atualizado',
        email: 'ricardo@procombate.com',
        cargo: 'professor',
        ativo: true
    }, { isCreate: false });
    assert.equal(okEdit.valid, true);
    assert.equal(okEdit.data.senha, null);

    // 3. Proteções de administrador (auto-remoção e último admin ativo)
    const selfDisable = equipeRoutes.checkAdminSafetyGuard({
        targetId: 1,
        actorId: 1,
        targetCurrentCargo: 'admin',
        targetCurrentAtivo: 1,
        nextCargo: 'admin',
        nextAtivo: 0,
        activeAdminsCount: 2,
        isDelete: false
    });
    assert.equal(selfDisable.allowed, false);

    const lastAdminDemote = equipeRoutes.checkAdminSafetyGuard({
        targetId: 2,
        actorId: 1,
        targetCurrentCargo: 'admin',
        targetCurrentAtivo: 1,
        nextCargo: 'professor',
        nextAtivo: 1,
        activeAdminsCount: 1,
        isDelete: false
    });
    assert.equal(lastAdminDemote.allowed, false);

    const deleteProfessor = equipeRoutes.checkAdminSafetyGuard({
        targetId: 3,
        actorId: 1,
        targetCurrentCargo: 'professor',
        targetCurrentAtivo: 1,
        nextCargo: 'professor',
        nextAtivo: 0,
        activeAdminsCount: 1,
        isDelete: true
    });
    assert.equal(deleteProfessor.allowed, true);

    // 4. Fallback hardcoded "Mestre Carlos" removido do Dossiê 360°
    const detalhesJs = fs.readFileSync(path.join(__dirname, '../public/js/aluno-detalhes.js'), 'utf8');
    assert.equal(detalhesJs.includes('Mestre Carlos'), false, 'Fallback Mestre Carlos deve ser removido do dossiê');
    assert.equal(detalhesJs.includes('Não Informado'), true, 'Fallback deve exibir Não Informado');
});

test('Regras de Domínio: Contagem de Faixas Pretendidas para Compras', () => {
    const examEligibilityService = require('../services/examEligibilityService');

    const resumo = examEligibilityService.summarizeIntendedBeltsForPurchase([
        {
            convite_status: 'pago',
            graduacao_pretendida_id: 2,
            graduacao_pretendida_nome: 'Prajied Amarelo',
            pretendida_cor_primaria: '#eab308',
            pretendida_ordem: 2
        },
        {
            convite_status: 'aceito',
            graduacao_pretendida_id: 2,
            graduacao_pretendida_nome: 'Prajied Amarelo',
            pretendida_cor_primaria: '#eab308',
            pretendida_ordem: 2
        },
        {
            convite_status: 'convidado',
            graduacao_pretendida_id: 3,
            graduacao_pretendida_nome: 'Prajied Amarelo e Branco',
            pretendida_cor_primaria: '#eab308',
            pretendida_cor_secundaria: '#ffffff',
            pretendida_ordem: 3,
            faixa_divergente: true
        },
        {
            convite_status: 'recusado',
            graduacao_pretendida_id: 2,
            graduacao_pretendida_nome: 'Prajied Amarelo',
            pretendida_ordem: 2
        },
        {
            convite_status: 'pago',
            aluno_excluido: true,
            graduacao_pretendida_id: 4,
            graduacao_pretendida_nome: 'Prajied Verde',
            pretendida_ordem: 4
        }
    ]);

    assert.equal(resumo.totais.pagos, 1);
    assert.equal(resumo.totais.aceitos, 1);
    assert.equal(resumo.totais.convidados, 1);
    assert.equal(resumo.totais.total_pagos_e_aceitos, 2);
    assert.equal(resumo.totais.total_ativos, 3);
    assert.equal(resumo.totais.ignorados_recusados_ou_excluidos, 2);
    assert.equal(resumo.totais.com_divergencia, 1);

    assert.equal(resumo.faixas.length, 2);
    assert.equal(resumo.faixas[0].nome, 'Prajied Amarelo');
    assert.equal(resumo.faixas[0].pagos, 1);
    assert.equal(resumo.faixas[0].aceitos, 1);
    assert.equal(resumo.faixas[0].total_pagos_e_aceitos, 2);
    assert.equal(resumo.faixas[1].nome, 'Prajied Amarelo e Branco');
    assert.equal(resumo.faixas[1].cor_secundaria, '#ffffff');
});

test('Regras de Domínio: Aprovação Manual de Convite pelo Professor', () => {
    const examEligibilityService = require('../services/examEligibilityService');

    assert.equal(examEligibilityService.normalizeExamBillingType('pix'), 'PIX');
    assert.equal(examEligibilityService.normalizeExamBillingType('BOLETO'), 'BOLETO');
    assert.equal(examEligibilityService.normalizeExamBillingType('UNDEFINED'), 'UNDEFINED');
    assert.equal(examEligibilityService.normalizeExamBillingType('CARTAO_INVALIDO'), 'PIX');

    const okWithBill = examEligibilityService.validateManualInviteAcceptance(
        { id: 1, status: 'convidado', aluno_deleted_at: null },
        { gerarCobranca: true }
    );
    assert.equal(okWithBill.allowed, true);
    assert.equal(okWithBill.mode, 'accept_and_bill');

    const okWithoutBill = examEligibilityService.validateManualInviteAcceptance(
        { id: 2, status: 'convidado', aluno_deleted_at: null },
        { gerarCobranca: false }
    );
    assert.equal(okWithoutBill.allowed, true);
    assert.equal(okWithoutBill.mode, 'accept_only');

    const okGenerateInvoice = examEligibilityService.validateManualInviteAcceptance(
        { id: 3, status: 'aceito', asaas_invoice_url: null, asaas_payment_id: null },
        { gerarCobranca: true }
    );
    assert.equal(okGenerateInvoice.allowed, true);
    assert.equal(okGenerateInvoice.mode, 'generate_invoice');

    const blockAceitoWithInvoice = examEligibilityService.validateManualInviteAcceptance(
        { id: 4, status: 'aceito', asaas_invoice_url: 'https://sandbox.asaas.com/i/abc' },
        { gerarCobranca: true }
    );
    assert.equal(blockAceitoWithInvoice.allowed, false);

    const blockAceitoNoBill = examEligibilityService.validateManualInviteAcceptance(
        { id: 5, status: 'aceito', asaas_invoice_url: null },
        { gerarCobranca: false }
    );
    assert.equal(blockAceitoNoBill.allowed, false);

    const blockPago = examEligibilityService.validateManualInviteAcceptance(
        { id: 6, status: 'pago' },
        { gerarCobranca: true }
    );
    assert.equal(blockPago.allowed, false);

    const blockRecusado = examEligibilityService.validateManualInviteAcceptance(
        { id: 7, status: 'recusado' },
        { gerarCobranca: true }
    );
    assert.equal(blockRecusado.allowed, false);

    const blockDeleted = examEligibilityService.validateManualInviteAcceptance(
        { id: 8, status: 'convidado', aluno_deleted_at: '2026-11-20T10:00:00Z' },
        { gerarCobranca: false }
    );
    assert.equal(blockDeleted.allowed, false);
});

test('Regras de Domínio: Badges da Sidebar exibem apenas pendências reais com tooltip', () => {
    const fs = require('fs');
    const path = require('path');
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');

    // Badges estáticos que enganavam o usuário foram removidos da barra lateral
    assert.equal(indexHtml.includes('id="total-exames-count"'), false);
    assert.equal(indexHtml.includes('id="total-golpes-count"'), false);
    assert.equal(indexHtml.includes('id="total-equipe-count"'), false);

    // Badges de pendência real possuem classe de alerta e tooltip descritivo
    assert.equal(indexHtml.includes('id="total-financeiro-pendentes-count"'), true);
    assert.equal(indexHtml.includes('title="Alunos com mensalidade em atraso"'), true);
    assert.equal(indexHtml.includes('id="total-missoes-pendentes-count"'), true);
    assert.equal(indexHtml.includes('title="Missões aguardando validação"'), true);
});

test('Regras de Domínio: Conquistas de Luta concedidas pelo Professor', () => {
    const conquistasService = require('../services/conquistasService');

    const presets = conquistasService.PROFESSOR_ACHIEVEMENT_PRESETS;
    assert.equal(presets.some(p => p.codigo === 'primeira_luta'), true);
    assert.equal(presets.some(p => p.codigo === 'seis_lutas'), true);
    assert.equal(presets.some(p => p.codigo === 'seis_vitorias_seguidas'), true);

    const invalidShort = conquistasService.validateProfessorAchievementPayload({
        titulo: 'Oi',
        descricao: 'Descrição válida'
    });
    assert.equal(invalidShort.valid, false);

    const invalidDesc = conquistasService.validateProfessorAchievementPayload({
        titulo: 'Primeira Luta',
        descricao: 'ab'
    });
    assert.equal(invalidDesc.valid, false);

    const okNormalized = conquistasService.validateProfessorAchievementPayload({
        codigo_preset: 'seis_vitorias_seguidas',
        titulo: '  6 Vitórias Consecutivas  ',
        descricao: '  Venceu 6 combates em sequência no evento regional.  ',
        categoria: 'Invalida',
        icone: '<script>',
        cor_hex: 'javascript:alert(1)',
        data_conquista: '2026-11-25'
    });
    assert.equal(okNormalized.valid, true);
    assert.equal(okNormalized.data.titulo, '6 Vitórias Consecutivas');
    assert.equal(okNormalized.data.categoria, 'Lutas');
    assert.equal(okNormalized.data.icone, '/assets/icones-conquistas/luvas-vermelhas.webp');
    assert.equal(okNormalized.data.cor_hex, '#f59e0b');
    assert.equal(okNormalized.data.data_conquista, '2026-11-25');

    const rowNorm = conquistasService.normalizeProfessorAchievementRow({
        id: 7,
        aluno_id: 1,
        titulo: 'Primeira Luta',
        descricao: 'Estreia oficial no ringue.',
        icone: '🥊',
        categoria: 'Lutas',
        cor_hex: '#f59e0b',
        data_conquista: '2026-11-24T00:00:00.000Z',
        professor_nome: null
    });
    assert.equal(rowNorm.id, 7);
    assert.equal(rowNorm.icone, '/assets/icones-conquistas/luvas-vermelhas.webp');
    assert.equal(rowNorm.data_conquista, '2026-11-24');
    assert.equal(rowNorm.professor_nome, 'Não Informado');
    assert.equal(rowNorm.origem, 'professor');
    assert.equal(rowNorm.desbloqueada, true);

    // Regressão de permissão frontend: AuthModule.can deve suportar manage_conquistas sem referências inexistentes
    const fs = require('fs');
    const path = require('path');
    const authJs = fs.readFileSync(path.join(__dirname, '../public/js/auth.js'), 'utf8');
    const detalhesJs = fs.readFileSync(path.join(__dirname, '../public/js/aluno-detalhes.js'), 'utf8');
    assert.equal(authJs.includes("case 'manage_conquistas':"), true);
    assert.equal(detalhesJs.includes("AuthModule.can('manage_conquistas')"), true);
    assert.equal(detalhesJs.includes('manage_graduacoes'), false);
    assert.equal(detalhesJs.includes('manage_avaliacoes'), false);

    // Modelos personalizados reutilizáveis
    const badCustom = conquistasService.validateCustomTemplatePayload({ titulo: 'X', descricao: 'Desc ok' });
    assert.equal(badCustom.valid, false);

    const okCustom = conquistasService.validateCustomTemplatePayload({
        titulo: '  Guerreiro de Torneio  ',
        descricao: '  Participou do campeonato estadual representando a equipe.  ',
        categoria: 'Campeonatos',
        icone: '🥇',
        cor_hex: '#FBbf24'
    });
    assert.equal(okCustom.valid, true);
    assert.equal(okCustom.data.titulo, 'Guerreiro de Torneio');
    assert.equal(okCustom.data.icone, '/assets/icones-conquistas/trofeu-dourado.webp');
    assert.equal(okCustom.data.cor_hex, '#fbbf24');

    const normCustom = conquistasService.normalizeCustomTemplateRow({
        id: 12,
        titulo: 'Guerreiro de Torneio',
        descricao: 'Participou do campeonato estadual.',
        icone: '🥇',
        categoria: 'Campeonatos',
        cor_hex: '#fbbf24'
    });
    assert.equal(normCustom.id, 12);
    assert.equal(normCustom.codigo, 'custom_12');
    assert.equal(normCustom.icone, '/assets/icones-conquistas/trofeu-dourado.webp');
    assert.equal(normCustom.custom, true);

    // Ícones oficiais (.webp em assets/icones-conquistas), upload personalizado e proteção contra XSS/traversal
    assert.equal(presets.every(p => p.icone.startsWith('/assets/icones-conquistas/') && p.icone.endsWith('.webp')), true);
    const rpgService = require('../services/rpgEvaluationService');
    assert.equal(rpgService.RPG_BADGES_CATALOG.every(b => b.icone.startsWith('/assets/icones-conquistas/') && b.icone.endsWith('.webp')), true);

    assert.equal(conquistasService.isImageIconUrl('/assets/icones-conquistas/trofeu-dourado.webp'), true);
    assert.equal(conquistasService.isImageIconUrl('/uploads/conquistas/icone-170000.png'), true);
    assert.equal(conquistasService.isImageIconUrl('/uploads/conquistas/icone-170000.webp'), true);
    assert.equal(conquistasService.isImageIconUrl('/uploads/conquistas/icone-170000.svg'), false);
    assert.equal(conquistasService.isImageIconUrl('/uploads/conquistas/../evil.png'), false);
    assert.equal(conquistasService.isImageIconUrl('https://evil.com/icon.png'), false);

    assert.equal(conquistasService.sanitizeAchievementIcon('/assets/icones-conquistas/luvas-douradas.webp'), '/assets/icones-conquistas/luvas-douradas.webp');
    assert.equal(conquistasService.sanitizeAchievementIcon('/uploads/conquistas/icone-170000.png'), '/uploads/conquistas/icone-170000.png');
    assert.equal(conquistasService.sanitizeAchievementIcon('🥊'), '/assets/icones-conquistas/luvas-vermelhas.webp');
    assert.equal(conquistasService.sanitizeAchievementIcon('🏆'), '/assets/icones-conquistas/trofeu-dourado.webp');
    assert.equal(conquistasService.sanitizeAchievementIcon('🐉'), '🐉');
    assert.equal(conquistasService.sanitizeAchievementIcon('javascript:alert(1)'), '/assets/icones-conquistas/luvas-vermelhas.webp');
    assert.equal(conquistasService.sanitizeAchievementIcon('<img src=x>'), '/assets/icones-conquistas/luvas-vermelhas.webp');

    const { parseUploadUrl } = require('../services/uploadStorage');
    assert.deepEqual(parseUploadUrl('/uploads/conquistas/icone-12345.png'), {
        folder: 'conquistas',
        filename: 'icone-12345.png',
        urlPath: '/uploads/conquistas/icone-12345.png'
    });
    assert.equal(parseUploadUrl('/uploads/conquistas/../secret.png'), null);
});

test('Regras de Domínio: Check-in Inteligente por Horário e Calendário de Presenças', () => {
    const smart = require('../services/checkinSmartService');

    // 1. Primeiro nome com desambiguação automática de homônimos
    const shortNames = smart.getDisplayShortNames([
        { id: 1, nome_completo: 'Lucas Silva' },
        { id: 2, nome_completo: 'Lucas Martins' },
        { id: 3, nome_completo: 'MARIA OLIVEIRA' }
    ]);
    assert.equal(shortNames.get(1), 'Lucas S.');
    assert.equal(shortNames.get(2), 'Lucas M.');
    assert.equal(shortNames.get(3), 'Maria');

    // 2. Ordenação inteligente: 1º check-in no topo, seguido pelo horário habitual atual, seguido pelos demais
    const alunos = [
        { id: 10, nome_completo: 'Carlos Souza' },     // treina às 07:00
        { id: 11, nome_completo: 'Ana Costa' },        // treina às 19:15 (horário atual)
        { id: 12, nome_completo: 'Pedro Novato' },     // 0 check-ins (1º check-in -> topo)
        { id: 13, nome_completo: 'Bruno Lima' }        // treina às 19:00 e às 20:00 (menos na faixa)
    ];
    const historyStats = new Map([
        [10, { total_checkins: 12, minutos_historico: [7 * 60, 7 * 60 + 10, 7 * 60 + 5] }],
        [11, { total_checkins: 15, minutos_historico: [19 * 60 + 15, 19 * 60 + 10, 19 * 60 + 20] }],
        [12, { total_checkins: 0, minutos_historico: [] }],
        [13, { total_checkins: 5, minutos_historico: [19 * 60 + 5, 21 * 60] }]
    ]);

    const ranked1910 = smart.rankStudentsForSmartCheckin(alunos, historyStats, {
        currentMinutes: 19 * 60 + 10,
        windowMinutes: 90
    });
    assert.equal(ranked1910[0].id, 12);
    assert.equal(ranked1910[0].is_primeiro_checkin, true);
    assert.equal(ranked1910[0].horario_habitual_label, '1º Check-in');
    assert.equal(ranked1910[1].id, 11);
    assert.equal(ranked1910[1].prioridade_grupo, 1);
    assert.equal(ranked1910[2].id, 13);
    assert.equal(ranked1910[3].id, 10);
    assert.equal(ranked1910[3].prioridade_grupo, 2);

    // 3. Filtro explícito por hora (07h coloca Carlos na frente de Ana/Bruno, mantendo 1º check-in no topo)
    const ranked07h = smart.rankStudentsForSmartCheckin(alunos, historyStats, {
        selectedHour: 7,
        windowMinutes: 90
    });
    assert.equal(ranked07h[0].id, 12);
    assert.equal(ranked07h[1].id, 10);
    assert.equal(ranked07h[1].horario_habitual_label, '07h');

    // 4. Extração de horários detectados
    const detected = smart.extractDetectedHours([
        { hora: 19 }, { hora: 19 }, { hora: 7 }, { hora: 20 }
    ]);
    assert.deepEqual(detected, [
        { hora: 7, label: '07h', total: 1 },
        { hora: 19, label: '19h', total: 2 },
        { hora: 20, label: '20h', total: 1 }
    ]);

    // 5. Calendário mensal de presenças (Novembro 2026: dia 1 = domingo)
    const cal = smart.buildAttendanceCalendarMonth(2026, 11, [
        { id: 1, data_local: '2026-11-04', hora_local: '19:05', modalidade_nome: 'Muay Thai', status: 'aprovado' },
        { id: 2, data_local: '2026-11-06', hora_local: '19:10', modalidade_nome: 'Muay Thai', status: 'bloqueado' }
    ], {
        todayIso: '2026-11-09',
        dataCadastro: '2026-11-02'
    });
    assert.equal(cal.total_dias, 30);
    assert.equal(cal.primeiro_dia_semana, 0);
    assert.equal(cal.dias[0].estado, 'antes_cadastro'); // 01/11 antes do cadastro (02/11)
    assert.equal(cal.dias[1].estado, 'ausente');        // 02/11 (segunda sem check-in)
    assert.equal(cal.dias[3].estado, 'presente');       // 04/11 presente
    assert.equal(cal.dias[5].estado, 'bloqueado');      // 06/11 bloqueado
    assert.equal(cal.dias[7].estado, 'descanso');       // 08/11 domingo sem aula
    assert.equal(cal.dias[8].hoje, true);               // 09/11 hoje
    assert.equal(cal.dias[9].estado, 'futuro');         // 10/11 futuro
    assert.equal(cal.totais.presentes, 1);
    assert.equal(cal.totais.bloqueados, 1);

    // 6. Conversão determinística para Feira de Santana / Bahia (GMT-3)
    const brMorning = smart.getBrazilNowParts(new Date('2026-11-26T09:30:00Z'));
    assert.equal(brMorning.dateIso, '2026-11-26');
    assert.equal(brMorning.hora, 6);
    assert.equal(brMorning.minuto, 30);
    assert.equal(brMorning.timeHm, '06:30');
    assert.equal(brMorning.sqlDateTime, '2026-11-26 06:30:00');

    const brSeven = smart.getBrazilNowParts(new Date('2026-11-26T10:00:00Z'));
    assert.equal(brSeven.hora, 7);
    assert.equal(brSeven.minuto, 0);
    assert.equal(brSeven.timeHm, '07:00');

    const brPrevNight = smart.getBrazilNowParts(new Date('2026-11-26T01:15:00Z'));
    assert.equal(brPrevNight.dateIso, '2026-11-25');
    assert.equal(brPrevNight.hora, 22);
    assert.equal(brPrevNight.minuto, 15);
    assert.equal(brPrevNight.sqlDateTime, '2026-11-25 22:15:00');

    // 7. Validação de cadastro de turmas, dias da semana e horários
    const turmaOk = smart.validateTurmaPayload({
        nome: '  Muay Thai Noturno  ',
        modalidade_id: '1',
        professor_id: '2',
        dias_semana: ['sex', 'seg', 'QUA', 'SEG'],
        horario_inicio: '19:00',
        horario_fim: '20:15',
        capacidade_maxima: '25'
    });
    assert.equal(turmaOk.valid, true);
    assert.equal(turmaOk.data.nome, 'Muay Thai Noturno');
    assert.equal(turmaOk.data.modalidade_id, 1);
    assert.equal(turmaOk.data.professor_id, 2);
    assert.equal(turmaOk.data.dias_semana, 'SEG,QUA,SEX');
    assert.equal(turmaOk.data.horario_inicio, '19:00:00');
    assert.equal(turmaOk.data.horario_fim, '20:15:00');
    assert.equal(turmaOk.data.capacidade_maxima, 25);

    assert.equal(smart.validateTurmaPayload({ nome: 'A', modalidade_id: 1, dias_semana: ['SEG'], horario_inicio: '19:00', horario_fim: '20:00' }).valid, false);
    assert.equal(smart.validateTurmaPayload({ nome: 'Turma 1', modalidade_id: 1, dias_semana: [], horario_inicio: '19:00', horario_fim: '20:00' }).valid, false);
    assert.equal(smart.validateTurmaPayload({ nome: 'Turma 1', modalidade_id: 1, dias_semana: ['SEG'], horario_inicio: '20:00', horario_fim: '19:00' }).valid, false);
    assert.equal(smart.validateTurmaPayload({ nome: 'Turma 1', modalidade_id: 1, dias_semana: ['SEG'], horario_inicio: '19:00', horario_fim: '20:00', capacidade_maxima: 999 }).valid, false);

    // 8. Ponderação por recência: check-in recente (18:32) vence empate contra antigo (01:00) mesmo às 07:50 da manhã
    const recencyStats = new Map([
        [99, {
            total_checkins: 2,
            minutos_historico: [18 * 60 + 32, 1 * 60 + 0],
            ultimo_checkin_data: '2026-11-26',
            ultimo_checkin_hora: '18:32'
        }]
    ]);
    const recencyRanked = smart.rankStudentsForSmartCheckin(
        [{ id: 99, nome_completo: 'Davi Almeida' }],
        recencyStats,
        { currentMinutes: 7 * 60 + 50, windowMinutes: 90 }
    );
    assert.equal(recencyRanked[0].horario_habitual_hora, 18);
    assert.equal(recencyRanked[0].horario_habitual_label, '18h');
    assert.equal(recencyRanked[0].ultimo_checkin_hora, '18:32');

    // 9. Sanitização anti-CSV Injection e geração de CSV UTF-8 BOM para Excel PT-BR
    assert.equal(smart.escapeCsvCell('=SUM(A1)'), "'=SUM(A1)");
    assert.equal(smart.escapeCsvCell('+cmd'), "'+cmd");
    assert.equal(smart.escapeCsvCell('Aluno; "Teste"'), '"Aluno; ""Teste"""');

    const csvDetalhado = smart.buildCheckinsCsv([
        {
            data_local: '2026-11-26',
            hora_checkin: '18:32',
            aluno_nome: 'Davi Almeida',
            cpf: '12345678901',
            modalidade_nome: 'Muay Thai',
            turma_nome: 'Noturno',
            status: 'aprovado',
            motivo_bloqueio: ''
        }
    ], 'detalhado');
    assert.equal(csvDetalhado.startsWith('\uFEFFData;Horário;Aluno;CPF;Modalidade;Turma;Status;Observação'), true);
    assert.equal(csvDetalhado.includes('26/11/2026;18:32;Davi Almeida;12345678901;Muay Thai;Noturno;aprovado;'), true);

    const csvResumo = smart.buildCheckinsCsv([
        {
            aluno_nome: 'Hosana Silva',
            status_cadastro: 'ativo',
            modalidade_nome: 'Muay Thai',
            total_presencas: 8,
            horario_habitual_hora: 8,
            ultimo_checkin_data: '2026-11-26',
            ultimo_checkin_hora: '08:05',
            dias_sem_treinar: 1
        }
    ], 'resumo_alunos');
    assert.equal(csvResumo.startsWith('\uFEFFAluno;Status Cadastro;Modalidade;Total Presenças;Horário Habitual;Último Check-in;Dias sem Treinar'), true);
    assert.equal(csvResumo.includes('Hosana Silva;ativo;Muay Thai;8;08h;26/11/2026 08:05;1'), true);
});

test('UI/UX Modal de Perfil do Aluno: ícones outline uniformes, hierarquia de ações, abas e escaneabilidade', () => {
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const detalhesJs = fs.readFileSync(path.join(__dirname, '../public/js/aluno-detalhes.js'), 'utf8');
    const componentsCss = fs.readFileSync(path.join(__dirname, '../public/css/components.css'), 'utf8');
    const responsiveCss = fs.readFileSync(path.join(__dirname, '../public/css/responsive.css'), 'utf8');

    const dossieSectionMatch = indexHtml.match(/<div class="modal-overlay" id="modal-dossie"[\s\S]*?<!-- MODAL: PROMOÇÃO/);
    assert.ok(dossieSectionMatch, 'Seção #modal-dossie deve existir em index.html');
    const dossieHtml = dossieSectionMatch[0];

    // Sem botão Fechar redundante no rodapé; mantém botão X com suporte a Esc/backdrop
    assert.equal(dossieHtml.includes('dossier-btn-fechar'), false);
    assert.equal(dossieHtml.includes('class="modal-footer"'), false);
    assert.ok(dossieHtml.includes('class="modal-close dossier-close-btn"'));

    // Ícones de aba padronizados em 17px outline com stroke-width 1.75 + circle-dollar-sign + indicadores
    const tabIconMatches = dossieHtml.match(/width="17" height="17"[^>]*stroke-width="1\.75"/g) || [];
    assert.equal(tabIconMatches.length, 5);
    assert.ok(dossieHtml.includes('data-lucide="circle-dollar-sign"'));
    assert.ok(dossieHtml.includes('id="dossie-tab-dot-graduacoes"'));
    assert.ok(dossieHtml.includes('id="dossie-tab-badge-financeiro"'));

    // Barra de ações sem emoji de luva, com hierarquia e botões outline 16px / ações inline 14px
    assert.equal(detalhesJs.includes('🥊'), false);
    assert.ok(detalhesJs.includes('dossier-action-primary'));
    assert.ok(detalhesJs.includes('dossier-action-amber'));
    assert.ok(detalhesJs.includes('dossier-action-neutral'));
    assert.ok(detalhesJs.includes('dossier-action-danger'));

    // Escaneabilidade, gênero por extenso, cópia segura sem XSS em onclick, Tipo Sanguíneo neutro e Emergência limpa
    assert.ok(detalhesJs.includes('formatGeneroDisplay'));
    assert.ok(detalhesJs.includes("'Feminino'"));
    assert.ok(detalhesJs.includes("'Masculino'"));
    assert.ok(detalhesJs.includes('data-copy-value="${UI.escapeHtml(phoneRaw)}"'));
    assert.ok(detalhesJs.includes('dossier-open-medical-btn'));
    assert.equal(detalhesJs.includes('Não registrado'), false);
    assert.ok(detalhesJs.includes('<span class="dossier-empty-value">Não informado</span>'));
    assert.ok(detalhesJs.includes('<span class="dossier-empty-value">—</span>'));
    assert.ok(detalhesJs.includes('getCurrentGraduationSummary'));

    // CSS desktop e responsivo mobile-first
    assert.match(componentsCss, /\.dossier-action-danger\s*\{[^}]*margin-left:\s*auto;/);
    assert.match(componentsCss, /\.dossier-info-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,/);
    assert.match(responsiveCss, /\.dossier-action-danger\s*\{[^}]*margin-left:\s*0;/);
    assert.match(responsiveCss, /\.dossier-info-grid\s*\{[^}]*grid-template-columns:\s*1fr;/);
});

test('Calendário de Presenças: registro retroativo ao segurar o clique e validação segura', () => {
    const smart = require('../services/checkinSmartService');
    const refNow = new Date('2026-11-27T12:45:00Z'); // 09:45 BRT

    const todayDefault = smart.resolveRetroactiveCheckinDateTime({}, refNow);
    assert.equal(todayDefault.valid, true);
    assert.equal(todayDefault.isRetroactive, false);
    assert.equal(todayDefault.dateIso, '2026-11-27');
    assert.equal(todayDefault.sqlDateTime, '2026-11-27 09:45:00');

    const pastOk = smart.resolveRetroactiveCheckinDateTime({ data_checkin: '2026-11-24', hora_checkin: '19:00' }, refNow);
    assert.equal(pastOk.valid, true);
    assert.equal(pastOk.isRetroactive, true);
    assert.equal(pastOk.dateIso, '2026-11-24');
    assert.equal(pastOk.timeHm, '19:00');
    assert.equal(pastOk.sqlDateTime, '2026-11-24 19:00:00');

    const sameDayWithTime = smart.resolveRetroactiveCheckinDateTime({ data_checkin: '2026-11-27', hora_checkin: '07:30' }, refNow);
    assert.equal(sameDayWithTime.valid, true);
    assert.equal(sameDayWithTime.isRetroactive, false);
    assert.equal(sameDayWithTime.sqlDateTime, '2026-11-27 07:30:00');

    // Rejeições de segurança / integridade
    assert.equal(smart.resolveRetroactiveCheckinDateTime({ data_checkin: '2026-11-28' }, refNow).valid, false);
    assert.equal(smart.resolveRetroactiveCheckinDateTime({ data_checkin: '2026-02-30' }, refNow).valid, false);
    assert.equal(smart.resolveRetroactiveCheckinDateTime({ data_checkin: '24/11/2026' }, refNow).valid, false);
    assert.equal(smart.resolveRetroactiveCheckinDateTime({ data_checkin: '2026-11-24', hora_checkin: '25:99' }, refNow).valid, false);

    // Verifica contrato frontend + RBAC no backend
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const detalhesJs = fs.readFileSync(path.join(__dirname, '../public/js/aluno-detalhes.js'), 'utf8');
    const checkinsRoute = fs.readFileSync(path.join(__dirname, '../routes/checkins.js'), 'utf8');

    assert.ok(indexHtml.includes('id="modal-checkin-retroativo"'));
    assert.ok(indexHtml.includes('id="form-checkin-retroativo"'));
    assert.ok(detalhesJs.includes('bindPresencasCalendarEvents'));
    assert.ok(detalhesJs.includes('openModalCheckinRetroativo'));
    assert.ok(detalhesJs.includes('is-pressing'));
    assert.ok(detalhesJs.includes('data-cal-date='));
    assert.ok(checkinsRoute.includes('resolveRetroactiveCheckinDateTime'));
    assert.ok(checkinsRoute.includes("['admin', 'professor', 'recepcao'].includes(req.user.cargo)"));
});

test('Segurança Crítica: isolamento JWT aluno vs equipe, revogação de logout, webhook fail-closed, OTP CSPRNG e HSTS', async () => {
    const asaasService = require('../services/asaasService');
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        // 1. Token de aluno deve receber HTTP 403 em TODAS as rotas da equipe (inclusive leitura e POST /api/checkins)
        const studentToken = jwt.sign(
            { id: 99, aluno_id: 99, nome: 'Aluno Teste', email: 'aluno@teste.com', cargo: 'aluno' },
            JWT_SECRET,
            { algorithm: 'HS256', expiresIn: '1h' }
        );
        const professorToken = jwt.sign(
            { id: 7, nome: 'Professor Teste', email: 'prof@teste.com', cargo: 'professor' },
            JWT_SECRET,
            { algorithm: 'HS256', expiresIn: '1h' }
        );

        const staffOnlyGets = [
            '/api/alunos',
            '/api/alunos/1',
            '/api/alunos/1/avaliacoes-desempenho',
            '/api/dashboard/stats',
            '/api/checkins/painel-inteligente',
            '/api/checkins/recentes',
            '/api/checkins/aluno/1/calendario',
            '/api/checkins/turmas',
            '/api/modalidades',
            '/api/modalidades/1/niveis',
            '/api/modalidades/equipe/professores',
            '/api/planos',
            '/api/wiki-golpes',
            '/api/wiki-golpes/1',
            '/api/rpg-formularios',
            '/api/rpg-formularios/1'
        ];

        for (const ep of staffOnlyGets) {
            const res = await fetch(`${baseUrl}${ep}`, {
                headers: { Authorization: `Bearer ${studentToken}` }
            });
            assert.equal(res.status, 403, `Aluno deve ser bloqueado (403) em GET ${ep}`);
        }

        const studentCheckinRes = await fetch(`${baseUrl}/api/checkins`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${studentToken}`
            },
            body: JSON.stringify({ aluno_id: 99 })
        });
        assert.equal(studentCheckinRes.status, 403, 'Aluno deve ser bloqueado (403) em POST /api/checkins');

        // 2. Logout deve revogar o JWT imediatamente (token não pode continuar sendo aceito)
        const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${professorToken}` }
        });
        assert.equal(logoutRes.status, 200);

        const afterLogoutRes = await fetch(`${baseUrl}/api/alunos`, {
            headers: { Authorization: `Bearer ${professorToken}` }
        });
        assert.equal(afterLogoutRes.status, 401, 'Token revogado pelo logout deve retornar 401');

        // 3. HSTS em conexões HTTPS atrás de proxy reverso
        const hstsRes = await fetch(`${baseUrl}/api/health`, {
            headers: { 'x-forwarded-proto': 'https' }
        });
        assert.equal(hstsRes.status, 200);
        assert.ok(hstsRes.headers.get('strict-transport-security')?.includes('max-age=31536000'));

        // 4. Webhook Asaas fail-closed fora do modo test quando token não configurado
        const prevEnv = process.env.NODE_ENV;
        const prevWebhookToken = process.env.ASAAS_WEBHOOK_TOKEN;
        try {
            process.env.NODE_ENV = 'production';
            process.env.ASAAS_WEBHOOK_TOKEN = '';
            assert.equal(asaasService.isValidWebhookToken('qualquer'), false);
            assert.equal(asaasService.isValidWebhookToken(''), false);

            process.env.ASAAS_WEBHOOK_TOKEN = 'segredo_webhook_prod_123';
            assert.equal(asaasService.isValidWebhookToken('errado'), false);
            assert.equal(asaasService.isValidWebhookToken('segredo_webhook_prod_123'), true);
        } finally {
            process.env.NODE_ENV = prevEnv;
            if (prevWebhookToken === undefined) {
                delete process.env.ASAAS_WEBHOOK_TOKEN;
            } else {
                process.env.ASAAS_WEBHOOK_TOKEN = prevWebhookToken;
            }
        }

        // 5. Verificações estáticas: OTP sem Math.random, fail-closed em portal, e limpeza de extras no upload wiki
        const authSrc = fs.readFileSync(path.join(__dirname, '../routes/auth.js'), 'utf8');
        const painelSrc = fs.readFileSync(path.join(__dirname, '../routes/painelAluno.js'), 'utf8');
        const missoesSrc = fs.readFileSync(path.join(__dirname, '../routes/missoes.js'), 'utf8');
        const wikiSrc = fs.readFileSync(path.join(__dirname, '../routes/wikiGolpes.js'), 'utf8');

        assert.equal(authSrc.includes('Math.random()'), false);
        assert.ok(authSrc.includes('crypto.randomInt(100000, 1000000)'));
        assert.ok(authSrc.includes('MAX_OTP_ATTEMPTS'));
        assert.ok(painelSrc.includes("process.env.NODE_ENV !== 'test' && !req.user"));
        assert.ok(missoesSrc.includes("process.env.NODE_ENV !== 'test' && !req.user"));
        assert.ok(wikiSrc.includes('allowedExts.test(ext) && allowedMimes.test(mime)'));
    } finally {
        server.close();
    }
});

test('Questionários RPG Customizados (Multi-Modalidade): Criação, Métricas Normalizadas, Snapshot e RBAC', async () => {
    const express = require('express');
    const http = require('http');
    const jwt = require('jsonwebtoken');
    const rpg = require('../services/rpgEvaluationService');
    const rpgFormulariosRoutes = require('../routes/rpgFormularios');

    // 1. Rejeita questionário sem algum dos 5 pilares
    const missingPillar = rpg.validateRpgQuestionnairePayload({
        nome: 'Jiu-Jitsu Incompleto',
        criterios: [
            { pilar: 'inteligencia', nome: 'Leitura de Guarda' },
            { pilar: 'destreza', nome: 'Passagem de Guarda' }
        ]
    });
    assert.ok(missingPillar.error);

    // 2. Rejeita pilar com mais de 8 critérios
    const tooMany = [];
    for (let i = 1; i <= 9; i++) tooMany.push({ pilar: 'inteligencia', nome: `Critério Int ${i}` });
    tooMany.push({ pilar: 'destreza', nome: 'Finalização' });
    tooMany.push({ pilar: 'agilidade', nome: 'Reposição de Guarda' });
    tooMany.push({ pilar: 'forca', nome: 'Base e Pressão' });
    tooMany.push({ pilar: 'vitalidade', nome: 'Gás no Rola' });
    const overLimit = rpg.validateRpgQuestionnairePayload({ nome: 'Excesso', criterios: tooMany });
    assert.ok(overLimit.error);

    // 3. Aceita questionário de Jiu-Jitsu com número variável de critérios por pilar (2, 3, 1, 2, 2 = 10 critérios)
    const jjPayload = rpg.validateRpgQuestionnairePayload({
        nome: 'Jiu-Jitsu — Avaliação Completa',
        descricao: 'Ficha oficial de Jiu-Jitsu preservando os 5 atributos RPG.',
        modalidade_id: 2,
        is_padrao: true,
        criterios: [
            { pilar: 'inteligencia', nome: 'Leitura de Guarda', isSparring: false },
            { pilar: 'inteligencia', nome: 'Estratégia no Rola', isSparring: true },
            { pilar: 'destreza', nome: 'Passagem de Guarda', isSparring: false },
            { pilar: 'destreza', nome: 'Raspagens', isSparring: false },
            { pilar: 'destreza', nome: 'Finalizações no Rola', isSparring: true },
            { pilar: 'agilidade', nome: 'Reposição de Guarda', isSparring: false },
            { pilar: 'forca', nome: 'Pegada e Isometria', isSparring: false },
            { pilar: 'forca', nome: 'Pressão de Quadril no Rola', isSparring: true },
            { pilar: 'vitalidade', nome: 'Fôlego no Rola (5 min)', isSparring: true },
            { pilar: 'vitalidade', nome: 'Recuperação entre Lutas', isSparring: false }
        ]
    });
    assert.equal(jjPayload.error, null);
    assert.equal(jjPayload.data.criterios.length, 10);

    // 4. Avaliação com trava de sparring + normalização exata 0..20 por pilar e 0..100 total
    const scoresMap = {};
    jjPayload.data.criterios.forEach((c) => {
        scoresMap[c.id] = 10; // Tudo 10 antes da trava
    });
    const evalLocked = rpg.evaluateRpgPayload(
        {
            apto_sparring: false,
            data_avaliacao: '2026-12-02',
            criterios: scoresMap
        },
        {
            questionnaire: {
                id: 77,
                nome: jjPayload.data.nome,
                modalidade_id: 2,
                modalidade_nome: 'Jiu-Jitsu',
                criterios: jjPayload.data.criterios
            }
        }
    );

    assert.equal(evalLocked.valid, true);
    assert.equal(evalLocked.data.trava_sparring_aplicada, true);
    // Inteligencia: 1 critério normal (10) + 1 sparring travado em 6 = 16 / 20 -> 16/20
    assert.equal(evalLocked.data.pilares.inteligencia, 16);
    // Destreza: 2 normais (10+10) + 1 sparring travado (6) = 26 / 30 -> round((26/30)*20) = 17
    assert.equal(evalLocked.data.pilares.destreza, 17);
    // Agilidade: 1 normal (10) = 10 / 10 -> 20/20
    assert.equal(evalLocked.data.pilares.agilidade, 20);
    // Força: 1 normal (10) + 1 sparring travado (6) = 16 / 20 -> 16/20
    assert.equal(evalLocked.data.pilares.forca, 16);
    // Vitalidade: 1 sparring travado (6) + 1 normal (10) = 16 / 20 -> 16/20
    assert.equal(evalLocked.data.pilares.vitalidade, 16);
    assert.equal(evalLocked.data.score_total, 85);
    assert.equal(evalLocked.data.rank_combate, 'A');

    // Nenhuma coluna legada pode gerar NaN
    Object.values(evalLocked.data.legacy).forEach((v) => {
        assert.equal(Number.isFinite(v), true, 'Coluna legada não pode ser NaN');
    });

    // 5. Snapshot _criterios_def preservado na reconstrução normalizeRpgRow
    const normalizedRow = rpg.normalizeRpgRow({
        id: 501,
        modelo_avaliacao: 'rpg',
        formulario_id: 77,
        formulario_nome: jjPayload.data.nome,
        apto_sparring: 0,
        score_inteligencia: evalLocked.data.pilares.inteligencia,
        score_destreza: evalLocked.data.pilares.destreza,
        score_agilidade: evalLocked.data.pilares.agilidade,
        score_forca: evalLocked.data.pilares.forca,
        score_vitalidade: evalLocked.data.pilares.vitalidade,
        score_total: evalLocked.data.score_total,
        rank_combate: evalLocked.data.rank_combate,
        rank_titulo: evalLocked.data.rank_titulo,
        criterios_json: JSON.stringify(evalLocked.data.criterios_json_payload)
    });
    assert.equal(normalizedRow.formulario_id, 77);
    assert.equal(normalizedRow.formulario_nome, jjPayload.data.nome);
    assert.equal(normalizedRow.modalidade_nome, 'Jiu-Jitsu');
    assert.equal(normalizedRow.criterios_definicao.length, 10);
    assert.equal(normalizedRow.foco_evolucao.criterios[0].nota, 6);

    // 6. RBAC HTTP em /api/rpg-formularios (aluno bloqueado em tudo, recepção bloqueada em escrita)
    const app = express();
    app.use(express.json());
    app.use('/api/rpg-formularios', rpgFormulariosRoutes);
    const server = await new Promise((resolve) => {
        const s = http.createServer(app);
        s.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
        const baseUrl = `http://127.0.0.1:${server.address().port}`;
        const JWT_SECRET = process.env.JWT_SECRET;
        const alunoToken = jwt.sign({ id: 9, aluno_id: 9, cargo: 'aluno' }, JWT_SECRET, { expiresIn: '1h' });
        const recepToken = jwt.sign({ id: 8, cargo: 'recepcao' }, JWT_SECRET, { expiresIn: '1h' });

        const unauthRes = await fetch(`${baseUrl}/api/rpg-formularios`);
        assert.equal(unauthRes.status, 401);

        const alunoPost = await fetch(`${baseUrl}/api/rpg-formularios`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alunoToken}` },
            body: JSON.stringify({})
        });
        assert.equal(alunoPost.status, 403);

        const recepPost = await fetch(`${baseUrl}/api/rpg-formularios`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${recepToken}` },
            body: JSON.stringify({})
        });
        assert.equal(recepPost.status, 403);

        const recepPut = await fetch(`${baseUrl}/api/rpg-formularios/1`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${recepToken}` },
            body: JSON.stringify({})
        });
        assert.equal(recepPut.status, 403);

        const recepDel = await fetch(`${baseUrl}/api/rpg-formularios/1`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${recepToken}` }
        });
        assert.equal(recepDel.status, 403);
    } finally {
        server.close();
    }
});

test('Edição de Avaliação RPG Existente: RBAC, Validação de Parâmetros e Contrato Frontend', async () => {
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        const alunoToken = jwt.sign({ id: 9, aluno_id: 9, cargo: 'aluno' }, JWT_SECRET, { expiresIn: '1h' });
        const recepToken = jwt.sign({ id: 8, cargo: 'recepcao' }, JWT_SECRET, { expiresIn: '1h' });
        const profToken = jwt.sign({ id: 7, cargo: 'professor' }, JWT_SECRET, { expiresIn: '1h' });

        // Sem autenticação -> 401
        const unauthPut = await fetch(`${baseUrl}/api/alunos/1/avaliacoes-desempenho/10`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        });
        assert.equal(unauthPut.status, 401);

        // Aluno -> 403
        const alunoPut = await fetch(`${baseUrl}/api/alunos/1/avaliacoes-desempenho/10`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alunoToken}` },
            body: JSON.stringify({})
        });
        assert.equal(alunoPut.status, 403);

        // Recepção -> 403
        const recepPut = await fetch(`${baseUrl}/api/alunos/1/avaliacoes-desempenho/10`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${recepToken}` },
            body: JSON.stringify({})
        });
        assert.equal(recepPut.status, 403);

        // Parâmetros inválidos com Professor -> 400
        const invalidParamPut = await fetch(`${baseUrl}/api/alunos/1/avaliacoes-desempenho/abc`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${profToken}` },
            body: JSON.stringify({})
        });
        assert.equal(invalidParamPut.status, 400);

        // Contrato frontend e backend
        const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
        const detalhesJs = fs.readFileSync(path.join(__dirname, '../public/js/aluno-detalhes.js'), 'utf8');
        const alunosRoute = fs.readFileSync(path.join(__dirname, '../routes/alunos.js'), 'utf8');

        assert.ok(indexHtml.includes('id="desempenho-edit-id"'));
        assert.ok(detalhesJs.includes('openEditAvaliacaoDesempenho'));
        assert.ok(detalhesJs.includes('use_original_snapshot'));
        assert.ok(alunosRoute.includes("router.put('/:id/avaliacoes-desempenho/:evalId'"));
    } finally {
        server.close();
    }
});

test('Dashboard e Header Mobile (Auditoria 8 Pontos): Formatação de Nomes, Métricas GMT-3, Contraste e Modalidade Única', () => {
    const domainRules = require('../services/domainRules');

    // 1. Formatação padronizada Title Case + Nome Curto
    const n1 = domainRules.formatShortDisplayName('ANDERSON DA LUZ CORREIA');
    assert.equal(n1.shortName, 'Anderson Correia');
    assert.equal(n1.fullFormatted, 'Anderson da Luz Correia');

    const n2 = domainRules.formatShortDisplayName('Davi Almeida');
    assert.equal(n2.shortName, 'Davi Almeida');

    const n3 = domainRules.formatShortDisplayName('Luís Felipe Silva Menezes Cosme Silva');
    assert.equal(n3.shortName, 'Luís Felipe Silva');
    assert.equal(n3.shortName.includes('...'), false);

    // 2. Backend dashboard (GMT-3, faturas a vencer, união matrículas+graduações, graduações/horários, sem LIMIT na frequência)
    const dashRouteSrc = fs.readFileSync(path.join(__dirname, '../routes/dashboard.js'), 'utf8');
    assert.ok(dashRouteSrc.includes('checkinSmartService.getBrazilNowParts()'));
    assert.ok(dashRouteSrc.includes('alunos_a_vencer'));
    assert.ok(dashRouteSrc.includes('valor_a_vencer_mes'));
    assert.ok(dashRouteSrc.includes('planos_modalidades'));
    assert.ok(dashRouteSrc.includes('graduacoes_dist'));
    assert.ok(dashRouteSrc.includes('horarios_dist'));
    assert.equal(/graficoFrequencia[\s\S]*LIMIT\s+10/i.test(dashRouteSrc), false);

    // 3. Frontend dashboard, index.html e CSS (contraste, escala 1.15, ranking sequencial, modalidade única, header agrupado)
    const dashJsSrc = fs.readFileSync(path.join(__dirname, '../public/js/dashboard.js'), 'utf8');
    const indexHtmlSrc = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const styleCssSrc = fs.readFileSync(path.join(__dirname, '../public/css/style.css'), 'utf8');
    const respCssSrc = fs.readFileSync(path.join(__dirname, '../public/css/responsive.css'), 'utf8');

    assert.ok(dashJsSrc.includes('Math.ceil(maxVal * 1.15)'));
    assert.ok(dashJsSrc.includes('const rankPos = idx + 1;'));
    assert.ok(dashJsSrc.includes('renderDistributionCard'));
    assert.ok(dashJsSrc.includes('a vencer'));
    assert.ok(indexHtmlSrc.includes('id="stat-inadimplentes-meta"'));
    assert.ok(indexHtmlSrc.includes('id="stat-receita-meta"'));
    assert.ok(indexHtmlSrc.includes('id="btn-topbar-more-mobile"'));
    assert.ok(indexHtmlSrc.includes('id="dashboard-dist-toggle"'));
    assert.ok(styleCssSrc.includes('color: #cbd5e1;'));
    assert.ok(respCssSrc.includes('.topbar-secondary-menu.open'));
});

test('Dashboard Distribuição por Horário: Agrupamento por Proximidade em Turmas Pré-Cadastradas', () => {
    const smart = require('../services/checkinSmartService');

    const turmas = [
        { id: 1, modalidade_id: 1, nome: 'Muay Thai Manhã', dias_semana: 'SEG,TER,QUA,QUI,SEX', horario_inicio: '07:00', horario_fim: '08:00' },
        { id: 2, modalidade_id: 1, nome: 'Muay Thai 18h', dias_semana: 'SEG,QUA,SEX', horario_inicio: '18:00', horario_fim: '19:00' },
        { id: 3, modalidade_id: 1, nome: 'Muay Thai Noite', dias_semana: 'SEG,TER,QUA,QUI,SEX', horario_inicio: '19:00', horario_fim: '20:00' },
        { id: 4, modalidade_id: 2, nome: 'Boxe Técnico', dias_semana: 'TER,QUI', horario_inicio: '19:00', horario_fim: '20:00' }
    ];

    const checkins = [
        // 2026-12-02 = QUA
        { aluno_id: 10, modalidade_id: 1, turma_id: null, data_local: '2026-12-02', hora_local: '06:50' }, // -> 07:00–08:00
        { aluno_id: 11, modalidade_id: 1, turma_id: null, data_local: '2026-12-02', hora_local: '18:20' }, // -> 18:00–19:00
        { aluno_id: 12, modalidade_id: 1, turma_id: null, data_local: '2026-12-02', hora_local: '18:48' }, // -> 19:00–20:00
        { aluno_id: 13, modalidade_id: 1, turma_id: null, data_local: '2026-12-02', hora_local: '19:15' }, // -> 19:00–20:00
        { aluno_id: 14, modalidade_id: 1, turma_id: 2, data_local: '2026-12-02', hora_local: '18:55' },    // explícito -> 18:00–19:00
        // 2026-12-03 = QUI
        { aluno_id: 15, modalidade_id: 2, turma_id: null, data_local: '2026-12-03', hora_local: '19:05' }, // -> Boxe 19:00–20:00
        // Fora de qualquer janela (> 90min)
        { aluno_id: 16, modalidade_id: 1, turma_id: null, data_local: '2026-12-02', hora_local: '00:10' }  // -> avulso
    ];

    const result = smart.aggregateCheckinsByScheduledTurmas(checkins, turmas);
    const byTurmaId = new Map(result.filter(r => r.turma_id).map(r => [r.turma_id, r]));

    assert.equal(byTurmaId.get(1).total_checkins, 1);
    assert.equal(byTurmaId.get(1).label, '07:00–08:00 • Muay Thai Manhã');
    assert.equal(byTurmaId.get(2).total_checkins, 2);
    assert.equal(byTurmaId.get(3).total_checkins, 2);
    assert.equal(byTurmaId.get(3).alunos_unicos, 2);
    assert.equal(byTurmaId.get(4).total_checkins, 1);

    const avulso = result.find(r => !r.is_turma_cadastrada);
    assert.ok(avulso);
    assert.equal(avulso.label, 'Horários Avulsos / Particulares');
    assert.equal(avulso.is_avulso_agrupado, true);
    assert.equal(avulso.total_checkins, 1);

    const dashRouteSrc = fs.readFileSync(path.join(__dirname, '../routes/dashboard.js'), 'utf8');
    assert.ok(dashRouteSrc.includes('aggregateCheckinsByScheduledTurmas'));
});

test('Telefones Completos com DDI (+55 / 55): Formatação Flexível, Validação, Asaas e Máscaras Frontend', () => {
    const domainRules = require('../services/domainRules');
    const asaasService = require('../services/asaasService');
    const whatsappService = require('../services/whatsappService');

    // 1. Brasil com DDI 55 (13 dígitos e 12 dígitos) -> <= 20 chars (VARCHAR(20))
    assert.equal(domainRules.formatPhoneFlexible('5575991123456'), '+55 (75) 99112-3456');
    assert.equal(domainRules.formatPhoneFlexible('+55 (75) 99112-3456'), '+55 (75) 99112-3456');
    assert.equal(domainRules.formatPhoneFlexible('557532211234'), '+55 (75) 3221-1234');
    assert.equal(domainRules.formatPhoneFlexible('5575991123456').length <= 20, true);

    // 2. Nacional 10-11 dígitos (inclusive DDD 55 do RS)
    assert.equal(domainRules.formatPhoneFlexible('75991123456'), '(75) 99112-3456');
    assert.equal(domainRules.formatPhoneFlexible('55991123456'), '(55) 99112-3456');

    // 3. Internacional com '+'
    assert.equal(domainRules.formatPhoneFlexible('+14155552671'), '+14155552671');

    // 4. Validação no backend
    const okDdi13 = domainRules.validatePhoneInput('5575991123456');
    assert.equal(okDdi13.valid, true);
    assert.equal(okDdi13.digits, '5575991123456');
    assert.equal(okDdi13.formatted, '+55 (75) 99112-3456');

    const okDdi12 = domainRules.validatePhoneInput('+557532211234');
    assert.equal(okDdi12.valid, true);
    assert.equal(okDdi12.formatted, '+55 (75) 3221-1234');

    const okNat = domainRules.validatePhoneInput('(75) 99112-3456');
    assert.equal(okNat.valid, true);

    const invalidShort = domainRules.validatePhoneInput('55759911');
    assert.equal(invalidShort.valid, false);

    // 5. Asaas (remove prefixo 55 quando 12-13 dígitos) e WhatsApp (mantém DDI 55)
    assert.equal(asaasService.cleanBrazilianPhone('+55 (75) 99112-3456'), '75991123456');
    assert.equal(asaasService.cleanBrazilianPhone('(75) 99112-3456'), '75991123456');
    assert.equal(whatsappService.normalizePhoneToDigits('+55 (75) 99112-3456'), '5575991123456');

    // 6. Contrato Frontend: maxlength 20 e ausência de corte em 11 dígitos quando há DDI 55
    const cadHtml = fs.readFileSync(path.join(__dirname, '../public/cadastro.html'), 'utf8');
    const painelHtml = fs.readFileSync(path.join(__dirname, '../public/painel-aluno.html'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const uiJs = fs.readFileSync(path.join(__dirname, '../public/js/ui.js'), 'utf8');
    const cadJs = fs.readFileSync(path.join(__dirname, '../public/js/cadastro.js'), 'utf8');
    const painelJs = fs.readFileSync(path.join(__dirname, '../public/js/painel-aluno.js'), 'utf8');

    assert.ok(cadHtml.includes('id="cad-whatsapp"') && cadHtml.includes('maxlength="20"'));
    assert.ok(painelHtml.includes('id="input-conta-telefone"') && painelHtml.includes('maxlength="20"'));
    assert.ok(indexHtml.includes('id="aluno-whatsapp"') && indexHtml.includes('maxlength="20"'));
    assert.ok(uiJs.includes('digitsAll.slice(0, 13)'));
    assert.ok(cadJs.includes('digitsAll.slice(0, 13)'));
    assert.ok(painelJs.includes('digitsAll.slice(0, 13)'));
});

test('Aba Alunos: Ordenação Recentes, Pontos de Cor na Foto e Inativação Automática', () => {
    const domainRules = require('../services/domainRules');
    const studentStatus = require('../services/studentStatusService');
    const hojeIso = '2026-12-04';

    // 1. Pontos de cor na foto do aluno
    assert.equal(
        domainRules.resolveAlunoAvatarStatus({ status: 'ativo', plano_nome: 'Mensal', matricula_status: 'ativa', faturas_atrasadas: 0 }).dotClass,
        'status-dot-ativo'
    );
    assert.equal(
        domainRules.resolveAlunoAvatarStatus({ status: 'ativo', plano_nome: null, matricula_status: null, faturas_atrasadas: 0 }).dotClass,
        'status-dot-warning'
    );
    assert.equal(
        domainRules.resolveAlunoAvatarStatus({ status: 'ativo', plano_nome: 'Mensal', faturas_atrasadas: 1 }).dotClass,
        'status-dot-danger'
    );
    assert.equal(
        domainRules.resolveAlunoAvatarStatus({ status: 'inativo', plano_nome: null, faturas_atrasadas: 2 }).dotClass,
        'status-dot-inativo'
    );

    // 2. Regras de inativação automática
    // Caso 1: 6 dias sem plano/check-in -> NÃO inativa
    assert.equal(
        studentStatus.evaluateAutoInactivationRule({
            status: 'ativo',
            created_at_iso: '2026-11-28',
            has_active_plan: 0,
            has_recent_checkin_7d: 0
        }, hojeIso).shouldInactivate,
        false
    );

    // Caso 1: 7+ dias sem plano e sem check-in -> INATIVA
    const res7d = studentStatus.evaluateAutoInactivationRule({
        status: 'ativo',
        created_at_iso: '2026-11-27',
        has_active_plan: 0,
        has_recent_checkin_7d: 0
    }, hojeIso);
    assert.equal(res7d.shouldInactivate, true);
    assert.equal(res7d.reason, 'sem_plano_e_sem_checkin_7d');

    // Caso 1: 10 dias sem plano, MAS com check-in nos últimos 7 dias -> NÃO inativa
    assert.equal(
        studentStatus.evaluateAutoInactivationRule({
            status: 'ativo',
            created_at_iso: '2026-11-24',
            has_active_plan: 0,
            has_recent_checkin_7d: 1
        }, hojeIso).shouldInactivate,
        false
    );

    // Caso 1: 10 dias COM plano ativo e sem check-in -> NÃO inativa
    assert.equal(
        studentStatus.evaluateAutoInactivationRule({
            status: 'ativo',
            created_at_iso: '2026-11-24',
            has_active_plan: 1,
            has_recent_checkin_7d: 0
        }, hojeIso).shouldInactivate,
        false
    );

    // Caso 2: Inadimplente > 30 dias e sem check-in nos últimos 30 dias -> INATIVA
    const res30d = studentStatus.evaluateAutoInactivationRule({
        status: 'ativo',
        created_at_iso: '2026-08-01',
        has_active_plan: 1,
        has_recent_checkin_30d: 0,
        oldest_overdue_due_date: '2026-11-03' // 31 dias atrás
    }, hojeIso);
    assert.equal(res30d.shouldInactivate, true);
    assert.equal(res30d.reason, 'inadimplente_30d_e_sem_checkin');

    // Caso 2: Inadimplente 40 dias, MAS com check-in nos últimos 30 dias -> NÃO inativa
    assert.equal(
        studentStatus.evaluateAutoInactivationRule({
            status: 'ativo',
            created_at_iso: '2026-08-01',
            has_active_plan: 1,
            has_recent_checkin_30d: 1,
            oldest_overdue_due_date: '2026-10-25'
        }, hojeIso).shouldInactivate,
        false
    );

    // Caso 2: Inadimplente exatamente 25 dias sem check-in -> NÃO inativa ainda
    assert.equal(
        studentStatus.evaluateAutoInactivationRule({
            status: 'ativo',
            created_at_iso: '2026-08-01',
            has_active_plan: 1,
            has_recent_checkin_30d: 0,
            oldest_overdue_due_date: '2026-11-09'
        }, hojeIso).shouldInactivate,
        false
    );

    // Carência de 7 dias após reativação manual pelo admin
    const graceRes = studentStatus.evaluateAutoInactivationRule({
        status: 'ativo',
        created_at_iso: '2026-08-01',
        reativado_em_iso: '2026-12-02',
        has_active_plan: 0,
        has_recent_checkin_7d: 0
    }, hojeIso);
    assert.equal(graceRes.shouldInactivate, false);
    assert.equal(graceRes.reason, 'grace_after_reactivation');

    // 3. Contratos backend & frontend
    const alunosRoute = fs.readFileSync(path.join(__dirname, '../routes/alunos.js'), 'utf8');
    const alunosJs = fs.readFileSync(path.join(__dirname, '../public/js/alunos.js'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const styleCss = fs.readFileSync(path.join(__dirname, '../public/css/style.css'), 'utf8');

    assert.ok(alunosRoute.includes("recentes: 'a.created_at DESC, a.id DESC'"));
    assert.ok(alunosRoute.includes('syncAutoInactiveStudents'));
    assert.ok(indexHtml.includes('id="filter-ordem"'));
    assert.ok(alunosJs.includes('status-dot-warning'));
    assert.ok(styleCss.includes('.avatar-status-dot.status-dot-warning'));
});

test('WhatsApp Envio em Massa Pausado (Anti-Bloqueio): Fila Sequencial, Pausa/Retomada, Circuit-Breaker e RBAC', async () => {
    const bulkMod = require('../services/whatsappBulkQueueService');
    const {
        BULK_PROFILES,
        WhatsAppBulkQueueService,
        prepareBulkItems,
        estimateDurationSeconds
    } = bulkMod;

    // 1. prepareBulkItems: deduplicação, opt-out, inválidos e personalização de saudação
    const prepared = prepareBulkItems(
        [
            { id: 1, nome_completo: 'Carlos Silva', telefone_whatsapp: '(75) 99111-1111', receber_whatsapp: 1 },
            { id: 2, nome_completo: 'Carlos Duplicado', telefone_whatsapp: '5575991111111', receber_whatsapp: 1 },
            { id: 3, nome_completo: 'Maria OptOut', telefone_whatsapp: '75992222222', receber_whatsapp: 0 },
            { id: 4, nome_completo: 'Sem Telefone', telefone_whatsapp: '', receber_whatsapp: 1 },
            { id: 5, nome_completo: 'Ana Costa', telefone_whatsapp: '75993333333', receber_whatsapp: 1 }
        ],
        (r) => (r.id === 5 ? 'Ana, treino confirmado hoje!' : 'Treino confirmado hoje às 19h!'),
        { personalizeGreeting: true }
    );

    assert.equal(prepared.items.length, 2);
    assert.equal(prepared.duplicados, 1);
    assert.equal(prepared.ignorados, 3);
    assert.match(prepared.items[0].texto, /^(Olá|Oi|Fala), Carlos!\n\nTreino confirmado hoje às 19h!$/);
    // Não duplica saudação se o texto já cita o nome
    assert.equal(prepared.items[1].texto, 'Ana, treino confirmado hoje!');
    assert.ok(estimateDurationSeconds(10, 'seguro') > 0);
    assert.equal(estimateDurationSeconds(0, 'seguro'), 0);

    // 2. Execução sequencial (concorrência = 1), pausas dentro do perfil e pausa longa de lote
    const queueSvc = new WhatsAppBulkQueueService();
    const callOrder = [];
    const recordedSleeps = [];
    let activeNow = 0;
    let maxConcurrency = 0;

    const recipients3 = [
        { id: 10, nome_completo: 'Aluno Um', telefone_whatsapp: '75991000001', receber_whatsapp: 1 },
        { id: 11, nome_completo: 'Aluno Dois', telefone_whatsapp: '75991000002', receber_whatsapp: 1 },
        { id: 12, nome_completo: 'Aluno Tres', telefone_whatsapp: '75991000003', receber_whatsapp: 1 }
    ];

    const enq = queueSvc.enqueueCampaign({
        titulo: 'Aviso Treino',
        recipients: recipients3,
        buildMessageFn: () => 'Oss! Aviso geral.',
        profileKey: 'seguro',
        profileOverride: {
            minDelayMs: 100,
            maxDelayMs: 200,
            batchSize: 2,
            batchRestMinMs: 500,
            batchRestMaxMs: 600,
            simulateTyping: true
        },
        sendFn: async (phone, text, tipo, opts) => {
            activeNow++;
            maxConcurrency = Math.max(maxConcurrency, activeNow);
            callOrder.push({ phone, tipo, simulateTyping: opts?.simulateTyping });
            await new Promise(r => setTimeout(r, 5));
            activeNow--;
            return { success: true };
        },
        sleepFn: async (ms) => {
            recordedSleeps.push(ms);
        }
    });

    assert.equal(enq.queued, true);
    assert.equal(enq.campaign.total_fila, 3);
    await queueSvc._runningPromise;

    assert.equal(maxConcurrency, 1, 'Envio em massa nunca deve rodar em paralelo');
    assert.equal(callOrder.length, 3);
    assert.ok(callOrder.every(c => c.simulateTyping === true && c.tipo === 'manual_massa'));
    // Intervalo 1 (< batchSize) deve ficar entre 100..200; Intervalo 2 (após 2º envio = batchSize) entre 500..600
    assert.equal(recordedSleeps.length, 2);
    assert.ok(recordedSleeps[0] >= 100 && recordedSleeps[0] <= 200);
    assert.ok(recordedSleeps[1] >= 500 && recordedSleeps[1] <= 600);
    assert.equal(queueSvc.getStatus().active.status, 'concluido');
    assert.equal(queueSvc.getStatus().quota.enviados_hoje, 3);

    // 3. Campanha concorrente deve falhar com statusCode 409 e limite diário com 429
    await queueSvc.resetForTests();
    let releaseFirst;
    const firstSendGate = new Promise(resolve => { releaseFirst = resolve; });
    queueSvc.enqueueCampaign({
        titulo: 'Campanha A',
        recipients: recipients3.slice(0, 2),
        buildMessageFn: () => 'Teste pausa',
        sendFn: async () => {
            await firstSendGate;
            return { success: true };
        },
        sleepFn: async () => { }
    });

    assert.throws(
        () => queueSvc.enqueueCampaign({
            titulo: 'Campanha Concorrente',
            recipients: recipients3.slice(0, 1),
            buildMessageFn: () => 'Bloqueada',
            sendFn: async () => ({ success: true }),
            sleepFn: async () => { }
        }),
        (err) => err && err.statusCode === 409
    );

    const pausedSnap = queueSvc.pause('Teste de pausa');
    assert.equal(pausedSnap.status, 'pausado');
    releaseFirst();
    await new Promise(r => setTimeout(r, 20));
    const canceledSnap = queueSvc.cancel();
    assert.equal(canceledSnap.status, 'cancelado');
    await queueSvc._runningPromise;

    // 4. Pause & Resume mantendo progresso sem duplicar, e Circuit-Breaker (3 falhas consecutivas)
    await queueSvc.resetForTests();
    let failCount = 0;
    const sentAfterResume = [];
    queueSvc.enqueueCampaign({
        titulo: 'Teste Circuit Breaker',
        recipients: [
            { id: 20, nome_completo: 'Falha 1', telefone_whatsapp: '75991000010', receber_whatsapp: 1 },
            { id: 21, nome_completo: 'Falha 2', telefone_whatsapp: '75991000011', receber_whatsapp: 1 },
            { id: 22, nome_completo: 'Falha 3', telefone_whatsapp: '75991000012', receber_whatsapp: 1 },
            { id: 23, nome_completo: 'Aluno Recuperado', telefone_whatsapp: '75991000013', receber_whatsapp: 1 }
        ],
        buildMessageFn: () => 'Teste CB',
        sendFn: async (phone) => {
            if (failCount < 3) {
                failCount++;
                return { success: false, error: 'Erro temporário Meta' };
            }
            sentAfterResume.push(phone);
            return { success: true };
        },
        sleepFn: async () => { }
    });

    // Aguarda pausa automática após 3 falhas consecutivas
    for (let i = 0; i < 30; i++) {
        if (queueSvc.getStatus().active?.status === 'pausado') break;
        await new Promise(r => setTimeout(r, 15));
    }
    const cbState = queueSvc.getStatus().active;
    assert.equal(cbState.status, 'pausado');
    assert.equal(cbState.falhas, 3);
    assert.equal(cbState.restantes, 1);
    assert.match(cbState.motivo_pausa || '', /3 falhas consecutivas/);

    const resumed = queueSvc.resume();
    assert.equal(resumed.status, 'em_andamento');
    await queueSvc._runningPromise;
    assert.deepEqual(sentAfterResume, ['5575991000013']);
    assert.equal(queueSvc.getStatus().active.status, 'concluido');

    // Limite diário esgotado -> 429
    await queueSvc.resetForTests();
    queueSvc.dailySentCount = queueSvc.dailyLimit;
    assert.throws(
        () => queueSvc.enqueueCampaign({
            titulo: 'Acima da Cota',
            recipients: recipients3.slice(0, 1),
            buildMessageFn: () => 'Teste cota',
            sendFn: async () => ({ success: true }),
            sleepFn: async () => { }
        }),
        (err) => err && err.statusCode === 429
    );
    await queueSvc.resetForTests();

    // 5. RBAC HTTP nos novos endpoints da fila WhatsApp (apenas admin)
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
        const noAuthGet = await fetch(`${baseUrl}/api/mensagens-config/fila-whatsapp`);
        assert.equal(noAuthGet.status, 401);

        const noAuthPause = await fetch(`${baseUrl}/api/mensagens-config/fila-whatsapp/pausar`, { method: 'POST' });
        assert.equal(noAuthPause.status, 401);

        const alunoToken = jwt.sign(
            { id: 90, nome: 'Aluno', cargo: 'aluno', tipo: 'aluno', aluno_id: 90 },
            JWT_SECRET,
            { algorithm: 'HS256', expiresIn: '5m' }
        );
        const profToken = jwt.sign(
            { id: 91, nome: 'Professor', cargo: 'professor' },
            JWT_SECRET,
            { algorithm: 'HS256', expiresIn: '5m' }
        );

        const alunoRes = await fetch(`${baseUrl}/api/mensagens-config/fila-whatsapp`, {
            headers: { Authorization: `Bearer ${alunoToken}` }
        });
        assert.equal(alunoRes.status, 403);

        const profPauseRes = await fetch(`${baseUrl}/api/mensagens-config/fila-whatsapp/pausar`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${profToken}` }
        });
        assert.equal(profPauseRes.status, 403);
    } finally {
        server.close();
    }

    // 6. Contratos de backend e frontend
    const msgRoute = fs.readFileSync(path.join(__dirname, '../routes/mensagensConfig.js'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const msgJs = fs.readFileSync(path.join(__dirname, '../public/js/mensagens-config.js'), 'utf8');

    assert.equal(msgRoute.includes('sendWhatsAppBatch'), false, 'Rajada paralela antiga deve ser removida');
    assert.ok(msgRoute.includes("router.get('/fila-whatsapp'"));
    assert.ok(msgRoute.includes("router.post('/fila-whatsapp/pausar'"));
    assert.ok(indexHtml.includes('id="msg-manual-antiban-box"'));
    assert.ok(indexHtml.includes('id="msg-manual-modo-envio"'));
    assert.ok(indexHtml.includes('id="msg-wa-queue-panel"'));
    assert.ok(indexHtml.includes('id="btn-wa-queue-pause"'));
    assert.ok(indexHtml.includes('id="btn-wa-queue-resume"'));
    assert.ok(indexHtml.includes('id="btn-wa-queue-cancel"'));
    assert.ok(indexHtml.includes('mensagens-config.js?v=1.7'));
    assert.ok(msgJs.includes('loadWaQueueStatus'));
    assert.ok(BULK_PROFILES.seguro && BULK_PROFILES.ultra_seguro && BULK_PROFILES.moderado);
});

test('WhatsApp Automáticas (Anti-Rajada e Simulação de Digitação): Fila Global Serializada, Typing Proporcional e Convites de Exame', async () => {
    const whatsappService = require('../services/whatsappService');

    // 1. Duração proporcional de digitação sempre dentro de 1500..4500ms
    const shortTyping = whatsappService.computeTypingDurationMs('Oi!');
    const longTyping = whatsappService.computeTypingDurationMs('A'.repeat(250));
    assert.ok(shortTyping >= 1500 && shortTyping <= 4500);
    assert.ok(longTyping >= 1500 && longTyping <= 4500);
    assert.ok(longTyping >= shortTyping, 'Texto longo deve resultar em digitação >= texto curto');

    // 2. Fila global serializada (3 chamadas simultâneas saem 1 por vez, com digitação e gap 4..8s)
    const origStatus = whatsappService.status;
    const origSock = whatsappService.sock;
    const origSleepFn = whatsappService._sleepFn;
    const origLastSentAt = whatsappService._lastSentAtMs;
    const origChain = whatsappService._dispatchChain;

    const eventsLog = [];
    const sleepDurations = [];
    let activeNow = 0;
    let maxConcurrency = 0;

    try {
        whatsappService.status = 'connected';
        whatsappService._lastSentAtMs = 0;
        whatsappService._dispatchChain = Promise.resolve();
        whatsappService._sleepFn = async (ms) => {
            sleepDurations.push(ms);
        };
        whatsappService.sock = {
            async onWhatsApp(digits) {
                return [{ exists: true, jid: `${digits}@s.whatsapp.net` }];
            },
            async sendPresenceUpdate(presence, jid) {
                eventsLog.push({ type: 'presence', presence, jid });
            },
            async sendMessage(jid, payload) {
                activeNow++;
                maxConcurrency = Math.max(maxConcurrency, activeNow);
                eventsLog.push({ type: 'message', jid, text: payload.text });
                await new Promise(r => setTimeout(r, 8));
                activeNow--;
            }
        };

        const p1 = whatsappService.sendTextMessage('75991000001', 'Pagamento confirmado!', 'auto_pagamento_mensalidade');
        const p2 = whatsappService.sendTextMessage('75991000002', 'Novo cadastro realizado!', 'auto_novo_cadastro_aluno');
        const p3 = whatsappService.sendTextMessage('75991000003', 'Matrícula confirmada com sucesso!', 'auto_matricula_confirmada');

        const results = await Promise.all([p1, p2, p3]);
        assert.ok(results.every(r => r.success === true));
        assert.equal(maxConcurrency, 1, 'Envios automáticos simultâneos devem ser estritamente serializados');

        // Cada mensagem deve seguir: composing -> paused -> message
        assert.equal(eventsLog.length, 9);
        for (let idx = 0; idx < 3; idx++) {
            const base = idx * 3;
            assert.equal(eventsLog[base].type, 'presence');
            assert.equal(eventsLog[base].presence, 'composing');
            assert.equal(eventsLog[base + 1].type, 'presence');
            assert.equal(eventsLog[base + 1].presence, 'paused');
            assert.equal(eventsLog[base + 2].type, 'message');
            assert.equal(eventsLog[base].jid, eventsLog[base + 1].jid);
            assert.equal(eventsLog[base].jid, eventsLog[base + 2].jid);
        }

        // Sleeps esperados: typing1, gap(1->2), typing2, gap(2->3), typing3 = 5 sleeps
        assert.equal(sleepDurations.length, 5);
        assert.ok(sleepDurations[0] >= 1500 && sleepDurations[0] <= 4500);
        assert.ok(sleepDurations[1] >= 3500 && sleepDurations[1] <= 8000, `Gap 1->2 esperado ~4-8s, obtido ${sleepDurations[1]}`);
        assert.ok(sleepDurations[2] >= 1500 && sleepDurations[2] <= 4500);
        assert.ok(sleepDurations[3] >= 3500 && sleepDurations[3] <= 8000, `Gap 2->3 esperado ~4-8s, obtido ${sleepDurations[3]}`);
        assert.ok(sleepDurations[4] >= 1500 && sleepDurations[4] <= 4500);

        // 3. skipGlobalGap: true (usado pela fila em massa) não soma intervalo extra de gap global, mas mantém digitação
        sleepDurations.length = 0;
        const massaRes = await whatsappService.sendTextMessage('75991000004', 'Aviso em massa', 'manual_massa', {
            simulateTyping: true,
            skipGlobalGap: true
        });
        assert.equal(massaRes.success, true);
        assert.equal(sleepDurations.length, 1);
        assert.ok(sleepDurations[0] >= 1500 && sleepDurations[0] <= 4500);
    } finally {
        whatsappService.status = origStatus;
        whatsappService.sock = origSock;
        whatsappService._sleepFn = origSleepFn;
        whatsappService._lastSentAtMs = origLastSentAt;
        whatsappService._dispatchChain = origChain;
    }

    // 4. Contratos em notificationConfigService, examesGraduacao e index.html
    const notifSvcSrc = fs.readFileSync(path.join(__dirname, '../services/notificationConfigService.js'), 'utf8');
    const examesSrc = fs.readFileSync(path.join(__dirname, '../routes/examesGraduacao.js'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');

    assert.ok(notifSvcSrc.includes('tipo: `auto_${eventKey}`'));
    assert.ok(notifSvcSrc.includes('tipo') && notifSvcSrc.includes('auto_admin_${eventKey}'));
    assert.ok(notifSvcSrc.includes('simulateTyping: true'));
    assert.equal(examesSrc.includes('Promise.allSettled(\n                    uniqueInvitedIds.map'), false);
    assert.ok(examesSrc.includes('minGapMs: 15000'));
    assert.ok(indexHtml.includes('id="msg-servicos-antiban-banner"'));
});

test('Check-in Fora da Grade, Registro Avulso/Particular e Agrupamento Único de Horários Avulsos', () => {
    const smart = require('../services/checkinSmartService');

    const turmas = [
        { id: 1, modalidade_id: 1, nome: 'Muay Thai Manhã', dias_semana: 'SEG,TER,QUA,QUI,SEX', horario_inicio: '07:00', horario_fim: '08:00' },
        { id: 2, modalidade_id: 1, nome: 'Muay Thai Noite', dias_semana: 'SEG,QUA,SEX', horario_inicio: '19:00', horario_fim: '20:00' },
        { id: 3, modalidade_id: 2, nome: 'Boxe Noite', dias_semana: 'SEG,QUA,SEX', horario_inicio: '19:00', horario_fim: '20:00' }
    ];

    // 1. findActiveScheduledTurma dentro da aula e tolerância ±30 min (2026-12-04 = SEX)
    const insideExact = smart.findActiveScheduledTurma(turmas, {
        dateIso: '2026-12-04',
        minutesOfDay: (19 * 60) + 15,
        modalidadeId: 2
    });
    assert.equal(insideExact.hasScheduledTurmas, true);
    assert.equal(insideExact.inSchedule, true);
    assert.equal(insideExact.activeTurma.id, 3, 'Deve priorizar a turma da mesma modalidade em caso de horário simultâneo');

    const insideToleranceBefore = smart.findActiveScheduledTurma(turmas, {
        dateIso: '2026-12-04',
        minutesOfDay: (6 * 60) + 35
    });
    assert.equal(insideToleranceBefore.inSchedule, true);
    assert.equal(insideToleranceBefore.activeTurma.id, 1);

    const outsideGap = smart.findActiveScheduledTurma(turmas, {
        dateIso: '2026-12-04',
        minutesOfDay: (14 * 60) + 30
    });
    assert.equal(outsideGap.hasScheduledTurmas, true);
    assert.equal(outsideGap.inSchedule, false);
    assert.equal(outsideGap.activeTurma, null);

    // Sábado (SAB) não tem nenhuma turma cadastrada
    const wrongDay = smart.findActiveScheduledTurma(turmas, {
        dateIso: '2026-12-05',
        minutesOfDay: (19 * 60) + 10
    });
    assert.equal(wrongDay.hasScheduledTurmas, true);
    assert.equal(wrongDay.inSchedule, false);

    // Sem nenhuma turma cadastrada -> não bloqueia check-in rápido
    const noTurmas = smart.findActiveScheduledTurma([], {
        dateIso: '2026-12-04',
        minutesOfDay: 14 * 60
    });
    assert.equal(noTurmas.hasScheduledTurmas, false);
    assert.equal(noTurmas.inSchedule, false);

    // 2. aggregateCheckinsByScheduledTurmas: múltiplos horários avulsos + registro_avulso=1 -> 1 única linha ao final
    const aggregated = smart.aggregateCheckinsByScheduledTurmas([
        { aluno_id: 1, modalidade_id: 1, turma_id: 1, registro_avulso: 0, data_local: '2026-12-04', hora_local: '07:10' },
        { aluno_id: 2, modalidade_id: 1, turma_id: null, registro_avulso: 0, data_local: '2026-12-04', hora_local: '00:10' },
        { aluno_id: 3, modalidade_id: 1, turma_id: null, registro_avulso: 0, data_local: '2026-12-04', hora_local: '11:30' },
        { aluno_id: 4, modalidade_id: 1, turma_id: null, registro_avulso: 0, data_local: '2026-12-04', hora_local: '14:20' },
        // Mesmo acontecendo às 18:55 (próximo à turma das 19h), se marcado como registro_avulso=1 vai para a linha avulsa
        { aluno_id: 3, modalidade_id: 1, turma_id: null, registro_avulso: 1, data_local: '2026-12-04', hora_local: '18:55' }
    ], turmas);

    const avulsoRows = aggregated.filter(r => !r.is_turma_cadastrada);
    assert.equal(avulsoRows.length, 1, 'Todos os registros avulsos/fora da grade devem ficar em uma única linha');
    assert.equal(avulsoRows[0].label, 'Horários Avulsos / Particulares');
    assert.equal(avulsoRows[0].is_avulso_agrupado, true);
    assert.equal(avulsoRows[0].total_checkins, 4);
    assert.equal(avulsoRows[0].alunos_unicos, 3, 'Aluno 3 apareceu 2x em avulso, deve contar 1 aluno único');
    assert.equal(aggregated[aggregated.length - 1].is_avulso_agrupado, true, 'Linha avulsa deve ficar sempre ao final');

    // 3. Contratos backend e frontend
    const checkinsRouteSrc = fs.readFileSync(path.join(__dirname, '../routes/checkins.js'), 'utf8');
    const checkinsJsSrc = fs.readFileSync(path.join(__dirname, '../public/js/checkins.js'), 'utf8');
    const dashboardJsSrc = fs.readFileSync(path.join(__dirname, '../public/js/dashboard.js'), 'utf8');
    const indexHtmlSrc = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');

    assert.ok(checkinsRouteSrc.includes('OUTSIDE_SCHEDULE'));
    assert.ok(checkinsRouteSrc.includes('registro_avulso'));
    assert.ok(checkinsJsSrc.includes('getActiveScheduleState'));
    assert.ok(checkinsJsSrc.includes('outsideSchedule: true'));
    assert.ok(dashboardJsSrc.includes('is_avulso_agrupado'));
    assert.ok(indexHtmlSrc.includes('id="checkin-outside-schedule-alert"'));
    assert.ok(indexHtmlSrc.includes('id="checkin-tipo-avulso"'));
    assert.ok(indexHtmlSrc.includes('checkins.js?v=2.5'));
    assert.ok(indexHtmlSrc.includes('dashboard.js?v=1.7'));
});

test('Guia Interativo Muay Thai: Controle Admin, Regra de Balão Único, CSP Same-Origin e RBAC', async () => {
    const guiaSvcMod = require('../services/guiaInterativoConfigService');
    const {
        normalizeGuiaConfig,
        shouldShowGuiaBalloon,
        guiaInterativoConfigService
    } = guiaSvcMod;

    // 1. Regras puras de configuração e exibição única do balão
    assert.deepEqual(
        normalizeGuiaConfig({ guia_ativo: false, balao_aviso_ativo: 'true', balao_versao: 3 }),
        { guia_ativo: false, balao_aviso_ativo: true, balao_versao: 3 }
    );
    assert.equal(shouldShowGuiaBalloon({ guia_ativo: true, balao_aviso_ativo: true }, false), true);
    assert.equal(shouldShowGuiaBalloon({ guia_ativo: true, balao_aviso_ativo: true }, true), false, 'Não deve reexibir após usuário clicar');
    assert.equal(shouldShowGuiaBalloon({ guia_ativo: true, balao_aviso_ativo: false }, false), false);
    assert.equal(shouldShowGuiaBalloon({ guia_ativo: false, balao_aviso_ativo: true }, false), false);

    // 2. RBAC HTTP e cabeçalhos CSP/X-Frame-Options dedicados ao guia
    const origGetConfig = guiaInterativoConfigService.getConfig.bind(guiaInterativoConfigService);
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        const noAuthCfg = await fetch(`${baseUrl}/api/wiki-golpes/guia-interativo/config`);
        assert.equal(noAuthCfg.status, 401);

        const noAuthPut = await fetch(`${baseUrl}/api/wiki-golpes/guia-interativo/config`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ guia_ativo: false })
        });
        assert.equal(noAuthPut.status, 401);

        const noAuthReset = await fetch(`${baseUrl}/api/wiki-golpes/guia-interativo/resetar-visualizacoes`, { method: 'POST' });
        assert.equal(noAuthReset.status, 401);

        const noAuthVisto = await fetch(`${baseUrl}/api/aluno/guia-interativo/visto`, { method: 'POST' });
        assert.equal(noAuthVisto.status, 401);

        const alunoToken = jwt.sign(
            { id: 90, nome: 'Aluno', cargo: 'aluno', tipo: 'aluno', aluno_id: 90 },
            JWT_SECRET,
            { algorithm: 'HS256', expiresIn: '5m' }
        );
        const profToken = jwt.sign(
            { id: 91, nome: 'Professor', cargo: 'professor' },
            JWT_SECRET,
            { algorithm: 'HS256', expiresIn: '5m' }
        );

        const alunoGetCfg = await fetch(`${baseUrl}/api/wiki-golpes/guia-interativo/config`, {
            headers: { Authorization: `Bearer ${alunoToken}` }
        });
        assert.equal(alunoGetCfg.status, 403);

        const profPutCfg = await fetch(`${baseUrl}/api/wiki-golpes/guia-interativo/config`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${profToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ guia_ativo: false })
        });
        assert.equal(profPutCfg.status, 403);

        const profReset = await fetch(`${baseUrl}/api/wiki-golpes/guia-interativo/resetar-visualizacoes`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${profToken}` }
        });
        assert.equal(profReset.status, 403);

        // Quando ativo: /guia-interativo-muay-thai/ retorna 200 com SAMEORIGIN + frame-ancestors 'self'
        guiaInterativoConfigService.getConfig = async () => ({ guia_ativo: true, balao_aviso_ativo: true, balao_versao: 1 });
        const guiaOkRes = await fetch(`${baseUrl}/guia-interativo-muay-thai/`);
        assert.equal(guiaOkRes.status, 200);
        assert.equal(guiaOkRes.headers.get('x-frame-options'), 'SAMEORIGIN');
        assert.ok(guiaOkRes.headers.get('content-security-policy')?.includes("frame-ancestors 'self'"));
        const guiaHtml = await guiaOkRes.text();
        assert.ok(guiaHtml.includes('Muay Thai Pro Combate'));

        // Demais rotas continuam blindadas com DENY
        const healthRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
        assert.ok(healthRes.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));

        // Quando desativado pelo admin: retorna 403
        guiaInterativoConfigService.getConfig = async () => ({ guia_ativo: false, balao_aviso_ativo: false, balao_versao: 1 });
        const guiaOffRes = await fetch(`${baseUrl}/guia-interativo-muay-thai/`);
        assert.equal(guiaOffRes.status, 403);
    } finally {
        guiaInterativoConfigService.getConfig = origGetConfig;
        server.close();
    }

    // 3. Contratos de frontend
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const wikiJs = fs.readFileSync(path.join(__dirname, '../public/js/wiki.js'), 'utf8');
    const painelHtml = fs.readFileSync(path.join(__dirname, '../public/painel-aluno.html'), 'utf8');
    const painelJs = fs.readFileSync(path.join(__dirname, '../public/js/painel-aluno.js'), 'utf8');
    const wikiAlunoHtml = fs.readFileSync(path.join(__dirname, '../public/wiki-aluno.html'), 'utf8');

    assert.ok(indexHtml.includes('id="admin-guia-interativo-card"'));
    assert.ok(indexHtml.includes('id="cfg-guia-interativo-ativo"'));
    assert.ok(indexHtml.includes('id="cfg-guia-balao-ativo"'));
    assert.ok(indexHtml.includes('wiki.js?v=5.0'));
    assert.ok(wikiJs.includes('loadGuiaConfig'));
    assert.ok(painelHtml.includes('id="wiki-spa-guia-card"'));
    assert.ok(painelHtml.includes('id="guia-interativo-balloon"'));
    assert.ok(painelHtml.includes('id="modal-guia-interativo"'));
    assert.ok(painelHtml.includes('painel-aluno.js?v=7.8'));
    assert.ok(painelJs.includes('renderGuiaInterativoUI'));
    assert.ok(painelJs.includes('abrirGuiaInterativo'));
    assert.ok(wikiAlunoHtml.includes('id="wiki-page-guia-card"'));
});

test('Arena 8-Bit PRO COMBATE: Conversão RPG -> Combate, Anti-Trapaça, CSP Same-Origin e RBAC', async () => {
    const arenaMod = require('../services/arenaCombatService');
    const {
        NOVICE_PILLARS,
        normalizeArenaConfig,
        resolveArchetypeSpecial,
        mapRpgToFighterStats,
        computeFighterPower,
        calculateMatchRankingPoints,
        deriveAiProfile,
        generateTrainingTip,
        resolveWikiRecommendation,
        validateMatchResultPayload,
        ArenaCombatService,
        arenaCombatService
    } = arenaMod;

    // 1. Conversão RPG -> Combate balanceada (~30% máx. vantagem) e ficha Novato (1pt/atributo) sem avaliação
    const rpgEvalMod = require('../services/rpgEvaluationService');
    assert.deepEqual(NOVICE_PILLARS, {
        inteligencia: 1,
        destreza: 1,
        agilidade: 1,
        forca: 1,
        vitalidade: 1
    });

    const noviceStats = mapRpgToFighterStats(null);
    assert.equal(noviceStats.avaliado_pelo_professor, false);
    assert.deepEqual(noviceStats.pilares, NOVICE_PILLARS);
    assert.equal(noviceStats.rank, 'D');
    assert.ok(noviceStats.combat_stats.maxHp >= 100 && noviceStats.combat_stats.maxHp <= 135);
    assert.match(generateTrainingTip(noviceStats, noviceStats, false), /1\/20/);

    // Garante que avaliações gravadas com modelo_avaliacao = 'rpg' puxam os pilares individuais reais
    const normA = rpgEvalMod.normalizeRpgRow({
        modelo_avaliacao: 'rpg',
        score_inteligencia: 16,
        score_destreza: 14,
        score_agilidade: 18,
        score_forca: 12,
        score_vitalidade: 15,
        score_total: 75,
        rank_combate: 'B',
        rank_titulo: 'Combatente'
    });
    const normB = rpgEvalMod.normalizeRpgRow({
        modelo_avaliacao: 'rpg',
        score_inteligencia: 7,
        score_destreza: 9,
        score_agilidade: 6,
        score_forca: 17,
        score_vitalidade: 11,
        score_total: 50,
        rank_combate: 'C',
        rank_titulo: 'Praticante'
    });
    const fighterA = mapRpgToFighterStats(normA);
    const fighterB = mapRpgToFighterStats(normB);
    assert.equal(fighterA.avaliado_pelo_professor, true);
    assert.equal(fighterA.rank, 'B');
    assert.deepEqual(fighterA.pilares_base, { inteligencia: 16, destreza: 14, agilidade: 18, forca: 12, vitalidade: 15 });
    assert.deepEqual(fighterA.pilares, { inteligencia: 21, destreza: 19, agilidade: 23, forca: 17, vitalidade: 20 });
    assert.equal(fighterB.avaliado_pelo_professor, true);
    assert.equal(fighterB.rank, 'C');
    assert.notDeepEqual(fighterA.pilares, fighterB.pilares);
    assert.equal(fighterB.pilares.forca, fighterA.pilares.forca);
    assert.ok(fighterA.combat_stats.moveSpeedMult > fighterB.combat_stats.moveSpeedMult);

    const arenaRoutesSrc = fs.readFileSync(path.join(__dirname, '../routes/arena.js'), 'utf8');
    assert.ok(arenaRoutesSrc.includes("= 'rpg'"), 'Query fetchLatestRpgByAlunoIds deve aceitar modelo_avaliacao = rpg');

    const maxStats = mapRpgToFighterStats({
        is_rpg: true,
        pilares: { inteligencia: 20, destreza: 20, agilidade: 20, forca: 20, vitalidade: 20 }
    });
    assert.equal(maxStats.avaliado_pelo_professor, true);
    assert.equal(maxStats.rank, 'S');
    assert.equal(maxStats.atributo_bonus_rank, 15);
    assert.equal(maxStats.pilares.forca, 35);
    assert.equal(maxStats.combat_stats.maxHp, 170);
    assert.equal(maxStats.combat_stats.damageMult, 1.42);
    assert.equal(maxStats.combat_stats.moveSpeedMult, 1.228);
    assert.equal(maxStats.combat_stats.parryWindowMs, 173);
    assert.equal(maxStats.combat_stats.counterBonus, 0.31);
    assert.ok(maxStats.combat_stats.maxHp > noviceStats.combat_stats.maxHp);
    assert.ok(maxStats.combat_stats.damageMult > noviceStats.combat_stats.damageMult);

    assert.deepEqual(
        normalizeArenaConfig({ arena_ativo: false, limite_diario_lutas: 999, boss_nivel: 99 }),
        {
            arena_ativo: false,
            limite_diario_lutas: 50,
            limite_lutas_por_oponente_dia: 1,
            permitir_sparring_ia: true,
            exigir_avaliacao_rpg: false,
            permitir_desafiar_sem_avaliacao: true,
            exigir_checkin_dias: 0,
            periodo_ranking_dias: 30,
            boss_ativo: true,
            boss_nome: 'Mestre Sombra — Desafio da Semana',
            boss_nivel: 20
        }
    );

    // Especiais únicos por arquétipo RPG e bônus de check-in recente (+5% fôlego)
    assert.equal(resolveArchetypeSpecial({ id: 'tanque_de_pressao' }).id, 'flying_knee');
    assert.equal(resolveArchetypeSpecial({ id: 'velocista_francoatirador' }).id, 'blitz_combo');
    assert.equal(resolveArchetypeSpecial({ id: 'estrategista_cirurgico' }).id, 'spinning_elbow');
    assert.equal(resolveArchetypeSpecial({ id: 'controlador_de_clinch' }).id, 'clinch_sweep');

    const baseStatsNoRitmo = mapRpgToFighterStats(normA, { emRitmoTreino: false });
    const bonusStatsRitmo = mapRpgToFighterStats(normA, { emRitmoTreino: true });
    assert.equal(baseStatsNoRitmo.em_ritmo_treino, false);
    assert.equal(bonusStatsRitmo.em_ritmo_treino, true);
    assert.ok(bonusStatsRitmo.combat_stats.staminaRegen > baseStatsNoRitmo.combat_stats.staminaRegen);

    const evoBonusStats = mapRpgToFighterStats(normA, {
        graduacaoOrdem: 4,
        emRitmoTreino: true,
        checkins30d: 12,
        missoesConcluidas: 3
    });
    assert.equal(evoBonusStats.bonus_evolucao.graduacao.hp_bonus, 6);
    assert.equal(evoBonusStats.bonus_evolucao.graduacao.dano_bonus_pct, 3);
    assert.equal(evoBonusStats.bonus_evolucao.graduacao.parry_bonus_ms, 9);
    assert.equal(evoBonusStats.bonus_evolucao.presenca.stamina_bonus, 6);
    assert.equal(evoBonusStats.bonus_evolucao.missoes.especial_bonus_pct, 6);
    assert.ok(evoBonusStats.combat_stats.maxHp > bonusStatsRitmo.combat_stats.maxHp);
    assert.ok(evoBonusStats.combat_stats.damageMult > bonusStatsRitmo.combat_stats.damageMult);
    assert.ok(evoBonusStats.combat_stats.maxStamina > bonusStatsRitmo.combat_stats.maxStamina);
    assert.ok(evoBonusStats.combat_stats.specialChargeMult > bonusStatsRitmo.combat_stats.specialChargeMult);

    const wikiSug = resolveWikiRecommendation(fighterA, fighterB, false);
    assert.ok(wikiSug.url.startsWith('/arena-muay-thai/guia.html#'));
    assert.equal(wikiSug.pilar, 'forca');
    const noviceGuideSug = resolveWikiRecommendation(noviceStats, fighterB, false);
    assert.equal(noviceGuideSug.url, '/arena-muay-thai/guia.html#evolucao');

    // 2. Perfil de IA por arquétipo e dica de treino real
    const aiEstrategista = deriveAiProfile({
        pilares: { inteligencia: 18, destreza: 17, agilidade: 12, forca: 10, vitalidade: 11 },
        arquetipo: { id: 'estrategista_cirurgico' }
    });
    assert.equal(aiEstrategista.estilo_label, 'Contra-Ataque Tático');
    assert.ok(aiEstrategista.parryRate > 0.15);

    const tipLoss = generateTrainingTip(
        { avaliado_pelo_professor: true, pilares: { inteligencia: 8, destreza: 8, agilidade: 7, forca: 8, vitalidade: 8 } },
        { avaliado_pelo_professor: true, pilares: { inteligencia: 8, destreza: 8, agilidade: 16, forca: 8, vitalidade: 8 } },
        false
    );
    assert.match(tipLoss, /Agilidade \(AGI\)/);

    // 3. Sessão de luta com match_token único (anti-forja / anti-duplicidade)
    const arenaSvcTest = new ArenaCombatService();
    const session = arenaSvcTest.createMatchSession({
        desafianteId: 10,
        oponenteId: 20,
        oponenteTipo: 'aluno',
        playerProfile: noviceStats,
        opponentProfile: maxStats
    });

    assert.equal(
        validateMatchResultPayload({ match_token: session.match_token, rounds_vencidos: 1, rounds_perdidos: 1, duracao_segundos: 30 }, session).valid,
        false,
        'Deve exigir que alguém tenha vencido 2 rounds'
    );
    assert.equal(
        validateMatchResultPayload({ match_token: session.match_token, rounds_vencidos: 2, rounds_perdidos: 0, duracao_segundos: 1 }, session).valid,
        false,
        'Deve rejeitar luta com duração menor que 4s'
    );

    const consumed = arenaSvcTest.consumeMatchSession(session.match_token, 10);
    assert.ok(consumed);
    const validRes = validateMatchResultPayload({
        match_token: session.match_token,
        rounds_vencidos: 2,
        rounds_perdidos: 1,
        duracao_segundos: 42,
        parries: 3,
        criticos: 4,
        especiais_usados: 1,
        dano_causado: 240
    }, consumed);
    assert.equal(validRes.valid, true);
    assert.equal(validRes.data.vencedor_lado, 'desafiante');
    const bossSession = arenaSvcTest.createMatchSession({
        desafianteId: 10,
        oponenteId: null,
        oponenteTipo: 'boss_semanal',
        playerProfile: noviceStats,
        opponentProfile: maxStats
    });
    assert.equal(bossSession.oponente_tipo, 'boss_semanal');
    assert.ok(arenaSvcTest.consumeMatchSession(bossSession.match_token, 10));

    // Reuso do mesmo token deve retornar null
    assert.equal(arenaSvcTest.consumeMatchSession(session.match_token, 10), null);

    // 4. RBAC HTTP e CSP/X-Frame-Options dedicados à Arena
    const origGetConfig = arenaCombatService.getConfig.bind(arenaCombatService);
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        assert.equal((await fetch(`${baseUrl}/api/arena/config`)).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/arena/config`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/aluno/arena/lobby`)).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/aluno/arena/iniciar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/aluno/arena/finalizar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);

        const alunoToken = jwt.sign(
            { id: 90, nome: 'Aluno', cargo: 'aluno', tipo: 'aluno', aluno_id: 90 },
            JWT_SECRET,
            { algorithm: 'HS256', expiresIn: '5m' }
        );
        const profToken = jwt.sign(
            { id: 91, nome: 'Professor', cargo: 'professor' },
            JWT_SECRET,
            { algorithm: 'HS256', expiresIn: '5m' }
        );

        assert.equal((await fetch(`${baseUrl}/api/arena/config`, { headers: { Authorization: `Bearer ${alunoToken}` } })).status, 403);
        assert.equal((await fetch(`${baseUrl}/api/arena/config`, { method: 'PUT', headers: { Authorization: `Bearer ${profToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ arena_ativo: false }) })).status, 403);

        arenaCombatService.getConfig = async () => ({ arena_ativo: true, limite_diario_lutas: 10 });
        const arenaOk = await fetch(`${baseUrl}/arena-muay-thai/`);
        assert.equal(arenaOk.status, 200);
        assert.equal(arenaOk.headers.get('x-frame-options'), 'SAMEORIGIN');
        const arenaCsp = arenaOk.headers.get('content-security-policy') || '';
        assert.ok(arenaCsp.includes("frame-ancestors 'self'"));
        assert.ok(arenaCsp.includes("script-src 'self';"));
        assert.equal(arenaCsp.includes("script-src 'self' 'unsafe-inline'"), false, 'CSP da Arena não deve permitir unsafe-inline em scripts');
        const arenaHtml = await arenaOk.text();
        assert.ok(arenaHtml.includes('ARENA PRO COMBATE 8-BIT'));

        const arenaGuiaOk = await fetch(`${baseUrl}/arena-muay-thai/guia.html`);
        assert.equal(arenaGuiaOk.status, 200);
        assert.equal(arenaGuiaOk.headers.get('x-frame-options'), 'SAMEORIGIN');
        const arenaGuiaCsp = arenaGuiaOk.headers.get('content-security-policy') || '';
        assert.ok(arenaGuiaCsp.includes("script-src 'self';"));
        const arenaGuiaHtml = await arenaGuiaOk.text();
        assert.ok(arenaGuiaHtml.includes('GUIA OFICIAL DA ARENA 8-BIT'));

        for (const assetPath of [
            '/arena-muay-thai/css/arena.css?v=1.9',
            '/arena-muay-thai/js/sound.js?v=1.1',
            '/arena-muay-thai/js/sprites.js?v=2.0',
            '/arena-muay-thai/js/engine.js?v=1.3',
            '/arena-muay-thai/js/lobby.js?v=2.2',
            '/arena-muay-thai/js/guia.js?v=1.0'
        ]) {
            const assetRes = await fetch(`${baseUrl}${assetPath}`);
            assert.equal(assetRes.status, 200, `Asset ${assetPath} deve retornar 200`);
        }

        const healthRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
        assert.ok(healthRes.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));

        arenaCombatService.getConfig = async () => ({ arena_ativo: false, limite_diario_lutas: 10 });
        const arenaOff = await fetch(`${baseUrl}/arena-muay-thai/`);
        assert.equal(arenaOff.status, 403);
        const arenaGuiaOff = await fetch(`${baseUrl}/arena-muay-thai/guia.html`);
        assert.equal(arenaGuiaOff.status, 403);
    } finally {
        arenaCombatService.getConfig = origGetConfig;
        server.close();
    }

    // 5. Contratos de frontend
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const arenaAdminJs = fs.readFileSync(path.join(__dirname, '../public/js/arena-admin.js'), 'utf8');
    const painelHtml = fs.readFileSync(path.join(__dirname, '../public/painel-aluno.html'), 'utf8');
    const painelJs = fs.readFileSync(path.join(__dirname, '../public/js/painel-aluno.js'), 'utf8');

    assert.ok(indexHtml.includes('id="nav-arena"'));
    assert.ok(indexHtml.includes('id="view-arena"'));
    assert.ok(indexHtml.includes('id="admin-arena-control-card"'));
    assert.ok(indexHtml.includes('id="cfg-arena-ativa"'));
    assert.ok(indexHtml.includes('id="cfg-arena-limite-oponente"'));
    assert.ok(indexHtml.includes('id="cfg-arena-boss-ativo"'));
    assert.ok(indexHtml.includes('id="cfg-arena-boss-nivel"'));
    assert.ok(indexHtml.includes('wiki.js?v=5.0'));
    assert.ok(indexHtml.includes('arena-admin.js?v=1.1'));
    assert.ok(arenaAdminJs.includes('loadArenaConfig'));
    assert.ok(painelHtml.includes('id="portal-arena-entry-card"'));
    assert.ok(painelHtml.includes('id="modal-arena-combate"'));
    assert.ok(painelHtml.includes('painel-aluno.js?v=7.8'));
    assert.ok(painelJs.includes('abrirArenaCombate'));
});

test('Guia Interativo Muay Thai: Controles Analógico, Agachar e Golpes 8-Bit', () => {
    const guiaPath = path.join(__dirname, '../public/guia-interativo-muay-thai/index.html');
    const html = fs.readFileSync(guiaPath, 'utf8');

    // 1. Contratos dos controles ergonômicos na tela
    assert.ok(html.includes('id="touchGamepad"'));
    assert.ok(html.includes('id="analogBase"'));
    assert.ok(html.includes('id="analogKnob"'));
    assert.ok(html.includes('id="btnAtkPunch"'));
    assert.ok(html.includes('id="btnAtkKick"'));
    assert.ok(html.includes('id="btnAtkKnee"'));
    assert.ok(html.includes('id="btnAtkElbow"'));
    assert.ok(html.includes('id="btnPad"'));
    assert.ok(html.includes('performStrike'));
    assert.ok(html.includes('dropThroughTimer'));
    assert.ok(html.includes("pose === 'crouch'"));
    assert.ok(html.includes("pose === 'knee'"));
    assert.ok(html.includes("pose === 'elbow'"));

    // 2. Valida sintaxe do script inline extraído (zero erros de compilação JS)
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/i);
    assert.ok(scriptMatch && scriptMatch[1], 'Deve conter bloco <script> inline no guia');
    assert.doesNotThrow(() => new Function(scriptMatch[1]), 'Script inline do guia deve compilar sem erros de sintaxe');
});

test('Arena 8-Bit PRO COMBATE: Módulos Externos, Controles Ergonômicos e Realismo 2D', () => {
    const arenaDir = path.join(__dirname, '../public/arena-muay-thai');
    const html = fs.readFileSync(path.join(arenaDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(arenaDir, 'css/arena.css'), 'utf8');
    const soundJs = fs.readFileSync(path.join(arenaDir, 'js/sound.js'), 'utf8');
    const spritesJs = fs.readFileSync(path.join(arenaDir, 'js/sprites.js'), 'utf8');
    const engineJs = fs.readFileSync(path.join(arenaDir, 'js/engine.js'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(arenaDir, 'js/lobby.js'), 'utf8');

    // 1. HTML limpo sem scripts/estilos inline (permite CSP script-src 'self')
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false, 'index.html não deve conter <script> inline');
    assert.equal(html.includes('<style>'), false, 'index.html não deve conter <style> inline');
    assert.ok(html.includes('/arena-muay-thai/css/arena.css?v=2.3'));
    assert.ok(html.includes('/arena-muay-thai/js/sound.js?v=1.1'));
    assert.ok(html.includes('/arena-muay-thai/js/sprites.js?v=2.2'));
    assert.ok(html.includes('/arena-muay-thai/js/engine.js?v=1.8'));
    assert.ok(html.includes('/arena-muay-thai/js/lobby.js?v=2.6'));

    assert.ok(html.includes('id="arenaTouchControls"'));
    assert.ok(html.includes('id="arenaAnalogBase"'));
    assert.ok(html.includes('id="arenaAnalogKnob"'));
    assert.ok(html.includes('id="arenaDirUp"'));
    assert.ok(html.includes('id="arenaDirDown"'));
    assert.ok(html.includes('id="arenaDirLeft"'));
    assert.ok(html.includes('id="arenaDirRight"'));
    assert.ok(html.includes('id="btnArenaJab"'));
    assert.ok(html.includes('id="btnArenaKick"'));
    assert.ok(html.includes('id="btnArenaKnee"'));
    assert.ok(html.includes('id="btnSpecialTouch"'));
    assert.ok(html.includes('id="btnFightExit"'));
    assert.ok(html.includes('id="btnOpenArenaGuide"'));
    assert.ok(html.includes('id="playerEvolutionBonuses"'));
    assert.ok(html.includes('id="btnStartWeeklyBoss"'));
    assert.ok(html.includes('id="btnResultOpenGuia"'));

    assert.ok(css.includes('body.is-fighting'));
    assert.ok(css.includes('width: 78px;'));
    assert.ok(css.includes('width: 72px;'));
    assert.ok(soundJs.includes('startSarama'));
    assert.ok(soundJs.includes('navigator.vibrate'));
    assert.ok(spritesJs.includes("pose === 'teep'"));
    assert.ok(spritesJs.includes("pose === 'elbow'"));
    assert.ok(spritesJs.includes("pose === 'cross'"));
    assert.ok(spritesJs.includes('showMongkon'));
    assert.ok(spritesJs.includes('emRitmoTreino'));
    assert.ok(engineJs.includes('arenaAnalog'));
    assert.ok(engineJs.includes('resetArenaControls'));
    assert.ok(engineJs.includes('syncCanvasResolution'));
    assert.ok(engineJs.includes('hitstopTimer'));
    assert.ok(engineJs.includes('shakeTime'));
    assert.ok(engineJs.includes('koSlowMoTimer'));
    assert.ok(engineJs.includes('MIN_BODY_DIST'));
    assert.ok(engineJs.includes('strikeTrails'));
    assert.ok(engineJs.includes('high_kick'));
    assert.ok(engineJs.includes('CLINCH!'));
    assert.ok(engineJs.includes('SWEEP!'));
    assert.ok(engineJs.includes('PRO COMBATE MUAY THAI'));
    assert.ok(engineJs.includes('CHECK DE CANELA!'));
    assert.ok(engineJs.includes('GUARDA QUEBRADA!'));
    assert.ok(engineJs.includes('COUNTER HIT!'));
    assert.ok(engineJs.includes('ESQUIVA!'));
    assert.ok(engineJs.includes('isExhausted'));
    assert.ok(engineJs.includes('OFEGANTE'));
    assert.ok(lobbyJs.includes('em_ritmo_treino'));
    assert.ok(lobbyJs.includes('bonus_evolucao'));
    assert.equal(html.includes('6/20') || lobbyJs.includes('6/20'), false, 'Texto antigo de ficha 6/20 não deve permanecer na Arena');
    assert.equal(html.includes('data-hold='), false, 'Botões antigos de D-Pad em linha devem ter sido substituídos pelo analógico');

    for (const [name, src] of [['sound.js', soundJs], ['sprites.js', spritesJs], ['engine.js', engineJs], ['lobby.js', lobbyJs]]) {
        assert.doesNotThrow(() => new Function(src), `Módulo ${name} deve compilar sem erros de sintaxe`);
    }
});

test('Arena 8-Bit PRO COMBATE: Guia Oficial (Como Jogar, Combos e Evolução com Graduação/Presença/Missões)', () => {
    const arenaDir = path.join(__dirname, '../public/arena-muay-thai');
    const html = fs.readFileSync(path.join(arenaDir, 'guia.html'), 'utf8');
    const guiaJs = fs.readFileSync(path.join(arenaDir, 'js/guia.js'), 'utf8');

    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false, 'guia.html não deve conter <script> inline');
    assert.ok(html.includes('/arena-muay-thai/js/guia.js?v=1.0'));
    assert.ok(html.includes('GUIA OFICIAL DA ARENA 8-BIT'));
    assert.ok(html.includes('id="como-jogar"'));
    assert.ok(html.includes('id="combos"'));
    assert.ok(html.includes('id="evolucao"'));
    assert.ok(html.includes('Sua Graduação (Prajied)'));
    assert.ok(html.includes('Avaliação Técnica RPG do Professor'));
    assert.ok(html.includes('Presença em Aula (Check-in Real)'));
    assert.ok(html.includes('Bônus das Tarefas Desafio (Missões)'));
    assert.ok(html.includes('Ranking Justo'));

    assert.doesNotThrow(() => new Function(guiaJs), 'Módulo guia.js deve compilar sem erros de sintaxe');
});

test('Arena 8-Bit PRO COMBATE: Fotos na Lista de Jogadores e Ranking Justo por Força', () => {
    const {
        mapRpgToFighterStats,
        computeFighterPower,
        calculateMatchRankingPoints
    } = require('../services/arenaCombatService');

    const novice = { ...mapRpgToFighterStats(null, { graduacaoOrdem: 1 }), prajied_ordem: 1 };
    const weakEval = {
        ...mapRpgToFighterStats({
            is_rpg: true,
            score_total: 25,
            pilares: { forca: 5, agilidade: 5, destreza: 5, vitalidade: 5, inteligencia: 5 }
        }, { graduacaoOrdem: 1 }),
        prajied_ordem: 1
    };
    const midEval = {
        ...mapRpgToFighterStats({
            is_rpg: true,
            score_total: 60,
            pilares: { forca: 12, agilidade: 12, destreza: 12, vitalidade: 12, inteligencia: 12 }
        }, { graduacaoOrdem: 3 }),
        prajied_ordem: 3
    };
    const strongEval = {
        ...mapRpgToFighterStats({
            is_rpg: true,
            score_total: 92,
            pilares: { forca: 19, agilidade: 18, destreza: 18, vitalidade: 19, inteligencia: 18 }
        }, { graduacaoOrdem: 8 }),
        prajied_ordem: 8
    };

    // Poder efetivo cresce conforme avaliação RPG e graduação
    const pNovice = computeFighterPower(novice);
    const pWeak = computeFighterPower(weakEval);
    const pMid = computeFighterPower(midEval);
    const pStrong = computeFighterPower(strongEval);
    assert.ok(pNovice < pWeak && pWeak < pMid && pMid < pStrong);

    // Ranking justo: vencer sem avaliação < vencer mais fraco < igual < mais forte
    const winVsNovice = calculateMatchRankingPoints(midEval, novice, true);
    const winVsWeak = calculateMatchRankingPoints(midEval, weakEval, true);
    const winVsEqual = calculateMatchRankingPoints(midEval, midEval, true);
    const winVsStrong = calculateMatchRankingPoints(midEval, strongEval, true);

    assert.equal(winVsNovice.pontos_desafiante, 4);
    assert.equal(winVsNovice.categoria, 'oponente_sem_avaliacao');
    assert.equal(winVsEqual.pontos_desafiante, 16);
    assert.ok(winVsWeak.pontos_desafiante >= 6 && winVsWeak.pontos_desafiante < winVsEqual.pontos_desafiante);
    assert.ok(winVsStrong.pontos_desafiante > winVsEqual.pontos_desafiante && winVsStrong.pontos_desafiante <= 30);
    assert.ok(winVsNovice.pontos_desafiante < winVsWeak.pontos_desafiante);

    // Novato vs Novato e Derrota / IA
    const noviceVsNovice = calculateMatchRankingPoints(novice, novice, true);
    assert.equal(noviceVsNovice.pontos_desafiante, 8);

    const lossVsStrong = calculateMatchRankingPoints(midEval, strongEval, false);
    assert.equal(lossVsStrong.pontos_desafiante, 0);
    assert.ok(lossVsStrong.pontos_oponente >= 2 && lossVsStrong.pontos_oponente <= 15);

    const iaMatch = calculateMatchRankingPoints(midEval, strongEval, true, { oponenteTipo: 'sparring_ia' });
    assert.equal(iaMatch.pontos_desafiante, 0);
    assert.equal(iaMatch.pontos_oponente, 0);

    // Contratos de fotos, ranking e CSP sem inline handlers
    const arenaDir = path.join(__dirname, '../public/arena-muay-thai');
    const arenaHtml = fs.readFileSync(path.join(arenaDir, 'index.html'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(arenaDir, 'js/lobby.js'), 'utf8');
    const arenaRoute = fs.readFileSync(path.join(__dirname, '../routes/arena.js'), 'utf8');

    assert.ok(arenaHtml.includes('ranking-rule-banner'));
    assert.ok(arenaHtml.includes('id="resultRankingBanner"'));
    assert.ok(lobbyJs.includes('fighter-avatar'));
    assert.ok(lobbyJs.includes('sanitizePhotoUrl'));
    assert.ok(lobbyJs.includes('pontos_ranking'));
    assert.equal(/\son(error|click)\s*=/i.test(arenaHtml) || /\son(error|click)\s*=/i.test(lobbyJs), false, 'Arena não deve usar inline event handlers bloqueados pela CSP');
    assert.ok(arenaRoute.includes('foto_perfil_url'));
    assert.ok(arenaRoute.includes('pontos_desafiante'));
    assert.ok(arenaRoute.includes('ORDER BY pontos_ranking DESC'));
});

test('Arena 8-Bit PRO COMBATE: Aba Dedicada e Regras Configuráveis (Limite por Oponente/Dia, RPG, Check-in, Sparring, Ranking)', () => {
    const {
        DEFAULT_ARENA_CONFIG,
        normalizeArenaConfig,
        evaluateChallengeEligibility
    } = require('../services/arenaCombatService');

    // 1. Clamping e valores padrão das novas regras configuráveis
    assert.equal(DEFAULT_ARENA_CONFIG.limite_lutas_por_oponente_dia, 1);
    const clampedCfg = normalizeArenaConfig({
        limite_lutas_por_oponente_dia: 99,
        exigir_checkin_dias: 45,
        periodo_ranking_dias: 2,
        permitir_sparring_ia: false,
        exigir_avaliacao_rpg: true,
        permitir_desafiar_sem_avaliacao: false
    });
    assert.equal(clampedCfg.limite_lutas_por_oponente_dia, 10);
    assert.equal(clampedCfg.exigir_checkin_dias, 30);
    assert.equal(clampedCfg.periodo_ranking_dias, 7);
    assert.equal(clampedCfg.permitir_sparring_ia, false);
    assert.equal(clampedCfg.exigir_avaliacao_rpg, true);
    assert.equal(clampedCfg.permitir_desafiar_sem_avaliacao, false);

    const unlimitedOppCfg = normalizeArenaConfig({ limite_lutas_por_oponente_dia: 0 });
    assert.equal(unlimitedOppCfg.limite_lutas_por_oponente_dia, 0);

    // 2. Regra de 1 luta por jogador desafiado por dia (editável)
    const evalPlayer = { avaliado_pelo_professor: true };
    const evalOpponent = { avaliado_pelo_professor: true };
    const noviceFighter = { avaliado_pelo_professor: false };

    const firstVsOpp = evaluateChallengeEligibility({
        cfg: DEFAULT_ARENA_CONFIG,
        playerProfile: evalPlayer,
        opponentProfile: evalOpponent,
        oponenteTipo: 'aluno',
        lutasHojeTotal: 0,
        lutasHojeContraOponente: 0
    });
    assert.equal(firstVsOpp.allowed, true);

    const secondVsOpp = evaluateChallengeEligibility({
        cfg: DEFAULT_ARENA_CONFIG,
        playerProfile: evalPlayer,
        opponentProfile: evalOpponent,
        oponenteTipo: 'aluno',
        lutasHojeTotal: 1,
        lutasHojeContraOponente: 1
    });
    assert.equal(secondVsOpp.allowed, false);
    assert.equal(secondVsOpp.status, 429);
    assert.equal(secondVsOpp.code, 'limite_por_oponente_dia');

    // Quando configurada para 2 lutas/dia ou 0 (ilimitado), permite a 2ª luta no mesmo dia
    const allowedTwoPerDay = evaluateChallengeEligibility({
        cfg: { ...DEFAULT_ARENA_CONFIG, limite_lutas_por_oponente_dia: 2 },
        playerProfile: evalPlayer,
        opponentProfile: evalOpponent,
        oponenteTipo: 'aluno',
        lutasHojeTotal: 1,
        lutasHojeContraOponente: 1
    });
    assert.equal(allowedTwoPerDay.allowed, true);

    const allowedUnlimitedPerOpp = evaluateChallengeEligibility({
        cfg: { ...DEFAULT_ARENA_CONFIG, limite_lutas_por_oponente_dia: 0 },
        playerProfile: evalPlayer,
        opponentProfile: evalOpponent,
        oponenteTipo: 'aluno',
        lutasHojeTotal: 5,
        lutasHojeContraOponente: 5
    });
    assert.equal(allowedUnlimitedPerOpp.allowed, true);

    // 3. Fair play, check-in obrigatório e Sparring IA
    const blockedCheckin = evaluateChallengeEligibility({
        cfg: { ...DEFAULT_ARENA_CONFIG, exigir_checkin_dias: 7 },
        playerProfile: evalPlayer,
        opponentProfile: evalOpponent,
        oponenteTipo: 'aluno',
        hasRecentCheckin: false
    });
    assert.equal(blockedCheckin.allowed, false);
    assert.equal(blockedCheckin.code, 'checkin_obrigatorio');

    const blockedPlayerRpg = evaluateChallengeEligibility({
        cfg: { ...DEFAULT_ARENA_CONFIG, exigir_avaliacao_rpg: true },
        playerProfile: noviceFighter,
        opponentProfile: evalOpponent,
        oponenteTipo: 'aluno'
    });
    assert.equal(blockedPlayerRpg.allowed, false);
    assert.equal(blockedPlayerRpg.code, 'exige_avaliacao_rpg');

    const blockedOppNoRpg = evaluateChallengeEligibility({
        cfg: { ...DEFAULT_ARENA_CONFIG, permitir_desafiar_sem_avaliacao: false },
        playerProfile: evalPlayer,
        opponentProfile: noviceFighter,
        oponenteTipo: 'aluno'
    });
    assert.equal(blockedOppNoRpg.allowed, false);
    assert.equal(blockedOppNoRpg.code, 'oponente_sem_avaliacao_bloqueado');

    const blockedSparring = evaluateChallengeEligibility({
        cfg: { ...DEFAULT_ARENA_CONFIG, permitir_sparring_ia: false },
        playerProfile: evalPlayer,
        oponenteTipo: 'sparring_ia'
    });
    assert.equal(blockedSparring.allowed, false);
    assert.equal(blockedSparring.code, 'sparring_desativado');

    // 4. Separação da aba Arena 8-Bit no menu admin (fora da Wiki) e integridade CSP
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const wikiSectionMatch = indexHtml.match(/<section class="view-section" id="view-wiki">([\s\S]*?)<\/section>/);
    const arenaSectionMatch = indexHtml.match(/<section class="view-section" id="view-arena">([\s\S]*?)<\/section>/);
    assert.ok(wikiSectionMatch && wikiSectionMatch[1], 'Seção #view-wiki deve existir');
    assert.ok(arenaSectionMatch && arenaSectionMatch[1], 'Seção #view-arena deve existir');
    assert.equal(wikiSectionMatch[1].includes('admin-arena-control-card'), false, 'Controle da Arena não deve mais ficar dentro da Wiki');
    assert.ok(arenaSectionMatch[1].includes('admin-arena-control-card'));
    assert.ok(arenaSectionMatch[1].includes('id="cfg-arena-limite-oponente"'));
    assert.ok(arenaSectionMatch[1].includes('id="cfg-arena-sparring-ia"'));
    assert.ok(arenaSectionMatch[1].includes('id="cfg-arena-exigir-rpg"'));
    assert.ok(arenaSectionMatch[1].includes('id="cfg-arena-permitir-sem-rpg"'));
    assert.ok(arenaSectionMatch[1].includes('id="cfg-arena-exigir-checkin-dias"'));
    assert.ok(arenaSectionMatch[1].includes('id="cfg-arena-periodo-ranking"'));

    const wikiJs = fs.readFileSync(path.join(__dirname, '../public/js/wiki.js'), 'utf8');
    const arenaAdminJs = fs.readFileSync(path.join(__dirname, '../public/js/arena-admin.js'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
    const authJs = fs.readFileSync(path.join(__dirname, '../public/js/auth.js'), 'utf8');
    const arenaHtml = fs.readFileSync(path.join(__dirname, '../public/arena-muay-thai/index.html'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(__dirname, '../public/arena-muay-thai/js/lobby.js'), 'utf8');

    assert.equal(wikiJs.includes('saveArenaConfig'), false, 'saveArenaConfig não deve permanecer em wiki.js');
    assert.ok(arenaAdminJs.includes('limite_lutas_por_oponente_dia'));
    assert.ok(appJs.includes("targetSection === 'arena'"));
    assert.ok(authJs.includes("case 'manage_arena'"));
    assert.equal(/\son(error|click)\s*=/i.test(arenaHtml) || /\son(error|click)\s*=/i.test(lobbyJs), false);

    for (const [name, src] of [['arena-admin.js', arenaAdminJs], ['wiki.js', wikiJs], ['lobby.js', lobbyJs]]) {
        assert.doesNotThrow(() => new Function(src), `Módulo ${name} deve compilar sem erros`);
    }
});

test('Arena 8-Bit PRO COMBATE: Persistência & Legado (Rivalidades, Bounty, Cinturão, Hall da Fama, Ghost DNA, Maestria, Torre e Cosméticos)', async () => {
    const {
        calculateBountyBonus,
        resolveBeltTransition,
        applyGhostDnaToAi,
        evaluateMasteryTitles,
        evaluateUnlockedCosmetics,
        sanitizeVictoryQuote,
        buildTowerLadder
    } = require('../services/arenaPersistenceService');

    // 1. Bounty por quebra de sequência invicta
    assert.equal(calculateBountyBonus(0), 0);
    assert.equal(calculateBountyBonus(2), 0);
    assert.equal(calculateBountyBonus(3), 4);
    assert.equal(calculateBountyBonus(6), 9);
    assert.equal(calculateBountyBonus(20), 12);

    // 2. Cinturão da Academia (Rei do Ringue)
    const vacantWin = resolveBeltTransition({ currentChampionId: null, currentDefenses: 0, desafianteId: 10, oponenteId: 20, venceu: true });
    assert.equal(vacantWin.changed, true);
    assert.equal(vacantWin.novoCampeaoId, 10);
    assert.equal(vacantWin.evento, 'conquistou_vago');

    const takeBelt = resolveBeltTransition({ currentChampionId: 20, currentDefenses: 3, desafianteId: 10, oponenteId: 20, venceu: true });
    assert.equal(takeBelt.changed, true);
    assert.equal(takeBelt.novoCampeaoId, 10);
    assert.equal(takeBelt.novasDefesas, 0);
    assert.equal(takeBelt.evento, 'tomou_cinturao');

    const defendBelt = resolveBeltTransition({ currentChampionId: 20, currentDefenses: 3, desafianteId: 10, oponenteId: 20, venceu: false });
    assert.equal(defendBelt.changed, true);
    assert.equal(defendBelt.novoCampeaoId, 20);
    assert.equal(defendBelt.novasDefesas, 4);
    assert.equal(defendBelt.evento, 'defendeu_cinturao');

    // 3. Ghost DNA adaptativo baseado no estilo real
    const baseAi = { aggression: 0.5, guardRate: 0.25, parryRate: 0.08, kickBias: 0.30, kneeBias: 0.20 };
    const noDna = applyGhostDnaToAi(baseAi, { dna_lutas: 1 });
    assert.equal(noDna.dna_ativo, false);

    const kickerDna = applyGhostDnaToAi(baseAi, {
        dna_lutas: 5, dna_socos: 10, dna_chutes: 50, dna_joelhos: 5, dna_clinch: 0, total_parries: 2
    });
    assert.equal(kickerDna.dna_ativo, true);
    assert.equal(kickerDna.dna_label, 'Chutador Pesado');
    assert.ok(kickerDna.kickBias > baseAi.kickBias);

    const parryDna = applyGhostDnaToAi(baseAi, {
        dna_lutas: 4, dna_socos: 20, dna_chutes: 10, dna_joelhos: 5, dna_clinch: 0, total_parries: 10
    });
    assert.equal(parryDna.dna_label, 'Muralha de Parry');
    assert.ok(parryDna.parryRate > baseAi.parryRate);

    // 4. Maestria Técnica & Cosméticos Desbloqueáveis + Sanitização de Frase
    const careerMax = {
        total_parries: 20, total_checks: 15, total_counters: 18, total_perfect_rounds: 4,
        total_boss_vitorias: 2, total_combos: 30, melhor_streak: 6, torre_melhor_andar: 5,
        total_vitorias_pvp: 8, cinturao_conquistas: 1
    };
    const titlesMax = evaluateMasteryTitles(careerMax);
    assert.equal(titlesMax.length, 8);
    assert.ok(titlesMax.every(t => t.desbloqueado), 'Todos os 8 títulos devem estar desbloqueados na carreira completa');

    const cosMax = evaluateUnlockedCosmetics(careerMax, { vitorias: 8, checkins30d: 10, isBeltHolder: true });
    assert.ok(cosMax.shorts.every(s => s.desbloqueado));
    assert.ok(cosMax.ringues.every(r => r.desbloqueado));

    const cosEmpty = evaluateUnlockedCosmetics({}, { vitorias: 0, checkins30d: 0, isBeltHolder: false });
    assert.equal(cosEmpty.shorts.find(s => s.id === 'padrao').desbloqueado, true);
    assert.equal(cosEmpty.shorts.find(s => s.id === 'campeao_dourado').desbloqueado, false);
    assert.equal(cosEmpty.ringues.find(r => r.id === 'tatame').desbloqueado, true);
    assert.equal(cosEmpty.ringues.find(r => r.id === 'templo').desbloqueado, false);

    assert.equal(sanitizeVictoryQuote('  Respeita o tatame!\n<script>  '), 'Respeita o tatame! script');
    assert.equal(sanitizeVictoryQuote('   '), null);

    // 5. Torre do Tatame (5 andares em ordem crescente e desafio adaptativo até para lutador máximo 20/20)
    const { mapRpgToFighterStats } = require('../services/arenaCombatService');
    const maxPlayer = mapRpgToFighterStats({
        is_rpg: true,
        score_total: 100,
        pilares: { forca: 20, agilidade: 20, destreza: 20, vitalidade: 20, inteligencia: 20 }
    }, { graduacaoOrdem: 10, checkins30d: 20, missoesConcluidas: 10 });
    const weakColleague = {
        id: 501,
        nome_curto: 'Colega Novato',
        ...mapRpgToFighterStats(null, { graduacaoOrdem: 1 })
    };
    const ladder = buildTowerLadder([weakColleague], maxPlayer, null);
    assert.equal(ladder.length, 5);
    assert.deepEqual(ladder.map(f => f.andar), [1, 2, 3, 4, 5]);
    assert.ok(ladder[0].opponent.combat_stats.maxHp < ladder[2].opponent.combat_stats.maxHp);
    assert.ok(ladder[2].opponent.combat_stats.maxHp < ladder[4].opponent.combat_stats.maxHp);
    assert.ok(ladder[4].opponent.combat_stats.maxHp > maxPlayer.combat_stats.maxHp, 'Chefe final da Torre deve escalar acima do HP do jogador máximo');
    assert.equal(ladder[4].rounds_to_win, 2, 'Andar 5 da Torre deve exigir MD3 (2 rounds)');
    assert.ok(ladder[4].ai_profile.reactionMs <= 145);
    assert.ok(ladder[4].ai_profile.comboRate >= 0.85);
    assert.equal(ladder[4].ai_profile.enrageEnabled, true);

    // 6. RBAC HTTP dos novos endpoints (401/403)
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
        assert.equal((await fetch(`${baseUrl}/api/arena/temporadas/encerrar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/aluno/arena/personalizar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/aluno/arena/torre/iniciar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/aluno/arena/torre/finalizar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);

        const profToken = jwt.sign({ id: 91, nome: 'Professor', cargo: 'professor' }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m' });
        assert.equal(
            (await fetch(`${baseUrl}/api/arena/temporadas/encerrar`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${profToken}`, 'Content-Type': 'application/json' },
                body: '{}'
            })).status,
            403
        );
    } finally {
        server.close();
    }

    // 7. Contratos de frontend + zero inline handlers na Arena
    const arenaDir = path.join(__dirname, '../public/arena-muay-thai');
    const arenaHtml = fs.readFileSync(path.join(arenaDir, 'index.html'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(arenaDir, 'js/lobby.js'), 'utf8');
    const engineJs = fs.readFileSync(path.join(arenaDir, 'js/engine.js'), 'utf8');
    const spritesJs = fs.readFileSync(path.join(arenaDir, 'js/sprites.js'), 'utf8');
    const arenaAdminJs = fs.readFileSync(path.join(__dirname, '../public/js/arena-admin.js'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');

    assert.ok(arenaHtml.includes('data-lobby-tab="maestria"'));
    assert.ok(arenaHtml.includes('id="beltChampionBanner"'));
    assert.ok(arenaHtml.includes('id="towerArcadeBanner"'));
    assert.ok(arenaHtml.includes('id="hallOfFameList"'));
    assert.ok(arenaHtml.includes('id="screen-title"'));
    assert.ok(arenaHtml.includes('id="titleBgCanvas"'));
    assert.ok(arenaHtml.includes('id="btnEnterArena"'));
    assert.ok(arenaHtml.includes('id="btnTitleRockToggle"'));
    assert.equal(arenaHtml.includes('id="titleRockStatus"'), false);
    assert.ok(arenaHtml.includes('PRO COMBATE'));
    assert.ok(indexHtml.includes('id="btn-admin-encerrar-temporada"'));
    assert.ok(spritesJs.includes('SHORT_STYLES'));
    assert.ok(spritesJs.includes('isBeltHolder'));
    assert.ok(engineJs.includes('LUMPINEE STADIUM 8-BIT'));
    assert.ok(engineJs.includes('MUAY THAI TEMPLE'));
    assert.ok(engineJs.includes('TORRE ANDAR'));
    assert.ok(engineJs.includes('aiGuardHoldTimer'));
    assert.ok(engineJs.includes('FÚRIA DO MESTRE!'));
    assert.ok(engineJs.includes('comboRate'));
    assert.ok(engineJs.includes('dodgeRate'));
    assert.ok(engineJs.includes('telegraphScale'));
    const soundJs = fs.readFileSync(path.join(arenaDir, 'js/sound.js'), 'utf8');
    assert.ok(soundJs.includes('startRockTheme'));
    assert.ok(soundJs.includes('stopRockTheme'));
    assert.ok(soundJs.includes('powerChord'));
    assert.ok(soundJs.includes('rockDrum'));
    assert.ok(lobbyJs.includes('startTitleAttractLoop'));
    assert.equal(/\son(error|click)\s*=/i.test(arenaHtml) || /\son(error|click)\s*=/i.test(lobbyJs), false);

    for (const [name, src] of [['sound.js', soundJs], ['sprites.js', spritesJs], ['engine.js', engineJs], ['lobby.js', lobbyJs], ['arena-admin.js', arenaAdminJs]]) {
        assert.doesNotThrow(() => new Function(src), `Módulo ${name} deve compilar sem erros`);
    }
});

test('Regras de Domínio / Auto-Cadastro: POST /api/auth/cadastro-aluno cadastra adulto e menor com DDI sem ReferenceError', async () => {
    const emailService = require('../services/emailService');
    const notificationConfigService = require('../services/notificationConfigService');

    const origGetConnection = pool.getConnection;
    const origSendVerificationEmail = emailService.sendVerificationEmail;
    const origDispatchEvent = notificationConfigService.dispatchEvent;

    const insertedAlunosParams = [];
    let rollbackCalled = 0;
    let commitCalled = 0;
    let shouldRejectDispatch = false;

    const fakeConn = {
        async beginTransaction() {},
        async query(sql, params = []) {
            const upper = String(sql).toUpperCase();
            if (upper.includes('FROM ALUNOS WHERE EMAIL') || upper.includes('FROM ALUNOS WHERE CPF')) {
                return [[]];
            }
            if (upper.includes('INSERT INTO ALUNOS')) {
                insertedAlunosParams.push(params);
                return [{ insertId: 100 + insertedAlunosParams.length }];
            }
            if (upper.includes('FROM MODALIDADES')) {
                return [[{ id: 1 }]];
            }
            if (upper.includes('FROM GRADUACOES_NIVEIS')) {
                return [[{ id: 2 }]];
            }
            if (upper.includes('INSERT INTO ALUNO_GRADUACOES')) {
                return [{ insertId: 1 }];
            }
            if (upper.includes('INSERT INTO USUARIOS_ALUNOS')) {
                return [{ insertId: 200 + insertedAlunosParams.length }];
            }
            if (upper.includes('INSERT INTO VERIFICACOES_EMAIL')) {
                return [{ insertId: 300 + insertedAlunosParams.length }];
            }
            return [[]];
        },
        async commit() {
            commitCalled++;
        },
        async rollback() {
            rollbackCalled++;
        },
        release() {}
    };

    pool.getConnection = async () => fakeConn;
    emailService.sendVerificationEmail = async () => ({ sent: true });
    notificationConfigService.dispatchEvent = () => {
        if (shouldRejectDispatch) {
            return Promise.reject(new Error('Falha simulada pós-commit'));
        }
        return Promise.resolve({ ok: true });
    };

    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        // 1. Atleta maior de idade com DDI +55 e notificação pós-commit rejeitada (não deve virar 500)
        shouldRejectDispatch = true;
        const adultRes = await fetch(`${baseUrl}/api/auth/cadastro-aluno`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                nome: 'Carlos',
                sobrenome: 'Silva',
                data_nascimento: '1995-05-10',
                genero: 'M',
                email: 'carlos.teste@procombate.com',
                senha: 'segredo123',
                telefone_whatsapp: '+55 11 99876-5432',
                foto_perfil_url: '/uploads/alunos/test.jpg',
                consentimento_biometria_lgpd: 1
            })
        });
        assert.equal(adultRes.status, 201, 'Cadastro de adulto deve retornar HTTP 201');
        const adultBody = await adultRes.json();
        assert.equal(adultBody.success, true);
        assert.equal(insertedAlunosParams[0][6], '+55 (11) 99876-5432');
        assert.equal(insertedAlunosParams[0][9], null);

        // 2. Atleta menor de idade com responsável e DDI +55
        shouldRejectDispatch = false;
        const minorRes = await fetch(`${baseUrl}/api/auth/cadastro-aluno`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                nome: 'Lucas',
                sobrenome: 'Silva',
                data_nascimento: '2014-05-10',
                genero: 'M',
                email: 'lucas.menor@procombate.com',
                senha: 'segredo123',
                telefone_whatsapp: '+55 11 99876-5432',
                responsavel_nome: 'Maria Silva',
                responsavel_telefone: '+55 11 91234-5678',
                foto_perfil_url: '/uploads/alunos/test-minor.jpg',
                consentimento_biometria_lgpd: 1
            })
        });
        assert.equal(minorRes.status, 201, 'Cadastro de menor com responsável deve retornar HTTP 201');
        const minorBody = await minorRes.json();
        assert.equal(minorBody.success, true);
        assert.equal(insertedAlunosParams[1][9], '+55 (11) 91234-5678');

        // 3. Atleta menor de idade sem responsável deve retornar 400 (nunca 500)
        const minorMissingGuardRes = await fetch(`${baseUrl}/api/auth/cadastro-aluno`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                nome: 'Pedro',
                sobrenome: 'Silva',
                data_nascimento: '2014-05-10',
                genero: 'M',
                email: 'pedro.menor@procombate.com',
                senha: 'segredo123',
                telefone_whatsapp: '11998765432',
                foto_perfil_url: '/uploads/alunos/test-minor-2.jpg'
            })
        });
        assert.equal(minorMissingGuardRes.status, 400, 'Cadastro de menor sem responsável deve retornar HTTP 400');

        assert.equal(commitCalled, 2, 'Commit deve ocorrer exatamente nos 2 cadastros válidos');
        assert.equal(rollbackCalled, 1, 'Rollback deve ocorrer apenas no cadastro rejeitado antes do commit');
    } finally {
        server.close();
        pool.getConnection = origGetConnection;
        emailService.sendVerificationEmail = origSendVerificationEmail;
        notificationConfigService.dispatchEvent = origDispatchEvent;
    }
});

test('Regras de Domínio / Planos e Pagamentos: Aluno e Admin contratam plano com forma de pagamento e Admin gera link de cartão Asaas', async () => {
    const { normalizePaymentMethod, STUDENT_PAYMENT_METHODS, mapPeriodicidadeToAsaasCycle } = require('../services/domainRules');
    const asaasService = require('../services/asaasService');
    const whatsappService = require('../services/whatsappService');
    const notificationConfigService = require('../services/notificationConfigService');
    const emailService = require('../services/emailService');

    // 1. Validação unitária de formas de pagamento (aluno restrito a PIX/Cartão) e builder de mensagem WhatsApp
    assert.equal(normalizePaymentMethod('pix').value, 'pix');
    assert.equal(normalizePaymentMethod('CREDIT_CARD').value, 'cartao_credito');
    assert.equal(normalizePaymentMethod('boleto').value, 'boleto');
    assert.equal(normalizePaymentMethod('dinheiro').value, 'dinheiro');
    assert.equal(normalizePaymentMethod('cartao_debito').value, 'cartao_debito');
    assert.equal(normalizePaymentMethod('cripto_invalida').valid, false);
    assert.equal(normalizePaymentMethod('boleto', { allowedMethods: STUDENT_PAYMENT_METHODS }).valid, false);
    assert.equal(normalizePaymentMethod('dinheiro', { allowedMethods: STUDENT_PAYMENT_METHODS }).valid, false);
    assert.equal(normalizePaymentMethod('cartao_credito', { allowedMethods: STUDENT_PAYMENT_METHODS }).value, 'cartao_credito');
    assert.equal(mapPeriodicidadeToAsaasCycle(3), 'QUARTERLY');
    assert.equal(mapPeriodicidadeToAsaasCycle(1), 'MONTHLY');

    const msgCard = asaasService.buildWhatsAppPaymentLinkMessage({
        alunoNome: 'Carlos Silva',
        planoNome: 'Muay Thai Ilimitado',
        competencia: '2026-12',
        valor: 199.9,
        dataVencimento: '2026-12-20',
        invoiceUrl: 'https://sandbox.asaas.com/i/pay_card_77',
        debitoRecorrente: true
    });
    assert.ok(msgCard.includes('Carlos'));
    assert.ok(msgCard.includes('Débito Recorrente'));
    assert.ok(msgCard.includes('https://sandbox.asaas.com/i/pay_card_77'));

    const waUrl = asaasService.buildWhatsAppShareUrl('(11) 99876-5432', msgCard);
    assert.ok(waUrl && waUrl.startsWith('https://wa.me/5511998765432?text='));

    // 2. Testes HTTP com stubs de pool/serviços restaurados no finally
    const origPoolQuery = pool.query;
    const origGetConnection = pool.getConnection;
    const origSendWhatsApp = whatsappService.sendTextMessage;
    const origDispatchEvent = notificationConfigService.dispatchEvent;
    const origSendVerificationEmail = emailService.sendVerificationEmail;
    const origCriarCliente = asaasService.criarOuBuscarCliente;
    const origCriarCobranca = asaasService.criarCobranca;
    const origCancelarCobranca = asaasService.cancelarCobranca;
    const origObterPixQrCode = asaasService.obterPixQrCode;
    const origCriarAssinatura = asaasService.criarAssinaturaRecorrente;
    const origCancelarAssinatura = asaasService.cancelarAssinatura;

    const matriculaInserts = [];
    const matriculaUpdates = [];
    const faturaBillingUpdates = [];
    const waCalls = [];
    const subscriptionCalls = [];
    let waShouldFail = false;
    let fat78State = {
        id: 78,
        matricula_id: 12,
        aluno_id: 50,
        competencia: '2026-12',
        valor_original: 199.9,
        data_vencimento: '2026-12-20',
        status: 'pendente',
        asaas_customer_id: 'cus_test_50',
        asaas_payment_id: 'pay_pix_sem_codigo',
        asaas_invoice_url: 'https://sandbox.asaas.com/i/pay_pix_sem_codigo',
        asaas_pix_qrcode: null,
        asaas_pix_copia_cola: null,
        asaas_billing_type: 'PIX',
        asaas_status: 'PENDING',
        matricula_debito_recorrente: 0,
        asaas_subscription_id: null,
        nome_completo: 'Carlos Teste',
        email: 'carlos@test.com',
        cpf: '12345678909',
        telefone_whatsapp: '(11) 99876-5432',
        plano_nome: 'Muay Thai Black',
        periodicidade_meses: 1
    };

    const handleQuery = async (sql, params = []) => {
        const upper = String(sql).toUpperCase();
        if (upper.includes('INFORMATION_SCHEMA.COLUMNS')) {
            return [[
                { COLUMN_NAME: 'forma_pagamento_preferida' },
                { COLUMN_NAME: 'debito_recorrente' },
                { COLUMN_NAME: 'asaas_subscription_id' }
            ]];
        }
        if (upper.includes('FROM PLANOS') && upper.includes('WHERE ID = ?')) {
            return [[{ id: 3, nome: 'Muay Thai Black', valor_mensal: 199.9, periodicidade_meses: 1 }]];
        }
        if (upper.includes('FROM ALUNOS WHERE EMAIL') || upper.includes('FROM ALUNOS WHERE CPF')) {
            return [[]];
        }
        if (upper.includes('FROM ALUNOS') && upper.includes('WHERE ID = ?')) {
            return [[{ id: 50, nome_completo: 'Carlos Teste', email: 'carlos@test.com', cpf: '12345678909', telefone_whatsapp: '(11) 99876-5432' }]];
        }
        if (upper.includes('FROM FATURAS F') && upper.includes('WHERE F.ID = ?')) {
            const targetId = Number(params[0]);
            if (targetId === 78) {
                return [[{ ...fat78State }]];
            }
            return [[{
                id: 77,
                matricula_id: 12,
                aluno_id: 50,
                competencia: '2026-12',
                valor_original: 199.9,
                data_vencimento: '2026-12-20',
                status: 'pendente',
                asaas_customer_id: null,
                asaas_payment_id: null,
                asaas_invoice_url: null,
                asaas_billing_type: null,
                asaas_status: null,
                matricula_debito_recorrente: 0,
                asaas_subscription_id: null,
                aluno_nome: 'Carlos Teste',
                nome_completo: 'Carlos Teste',
                email: 'carlos@test.com',
                cpf: '12345678909',
                telefone_whatsapp: '(11) 99876-5432',
                plano_nome: 'Muay Thai Black',
                periodicidade_meses: 1
            }]];
        }
        if (upper.includes('FROM MATRICULAS') && upper.includes("STATUS = 'ATIVA'")) {
            return [[]];
        }
        if (upper.includes('FROM FATURAS') && upper.includes('AND COMPETENCIA = ?')) {
            return [[]];
        }
        if (upper.includes('INSERT INTO ALUNOS')) {
            return [{ insertId: 50 }];
        }
        if (upper.includes('INSERT INTO USUARIOS_ALUNOS')) {
            return [{ insertId: 500 }];
        }
        if (upper.includes('INSERT INTO VERIFICACOES_EMAIL')) {
            return [{ insertId: 600 }];
        }
        if (upper.includes('INSERT INTO MATRICULAS')) {
            matriculaInserts.push(params);
            return [{ insertId: 90 + matriculaInserts.length }];
        }
        if (upper.includes('UPDATE MATRICULAS SET')) {
            matriculaUpdates.push({ sql, params });
            return [{ affectedRows: 1 }];
        }
        if (upper.includes('INSERT INTO FATURAS')) {
            return [{ insertId: 77 + matriculaInserts.length }];
        }
        if (upper.includes('UPDATE FATURAS SET') && upper.includes('ASAAS_PIX_COPIA_COLA')) {
            fat78State.asaas_pix_qrcode = params[0];
            fat78State.asaas_pix_copia_cola = params[1];
            faturaBillingUpdates.push(params);
            return [{ affectedRows: 1 }];
        }
        if (upper.includes('UPDATE FATURAS SET') && upper.includes('ASAAS_BILLING_TYPE')) {
            faturaBillingUpdates.push(params);
            return [{ affectedRows: 1 }];
        }
        return [[]];
    };

    const fakeConn = {
        async beginTransaction() {},
        query: handleQuery,
        async commit() {},
        async rollback() {},
        release() {}
    };

    pool.query = handleQuery;
    pool.getConnection = async () => fakeConn;
    emailService.sendVerificationEmail = async () => ({ sent: true });
    notificationConfigService.dispatchEvent = () => Promise.resolve({ ok: true });
    asaasService.criarOuBuscarCliente = async () => ({ id: 'cus_test_50' });
    asaasService.cancelarCobranca = async () => ({ deleted: true });
    asaasService.cancelarAssinatura = async () => ({ deleted: true });
    asaasService.obterPixQrCode = async (payId) => ({
        encodedImage: 'BASE64_QR_RECOVERED',
        payload: `00020101021226840014br.gov.bcb.pix2562procombate-${payId}5802BR`
    });
    asaasService.criarCobranca = async ({ billingType }) => ({
        id: `pay_${billingType}_77`,
        status: 'PENDING',
        billingType,
        invoiceUrl: `https://sandbox.asaas.com/i/pay_${billingType}_77`,
        pixQrCode: billingType === 'PIX' ? { encodedImage: 'QR_NEW', payload: '000201_PIX_NEW' } : null,
        is_mock: true
    });
    asaasService.criarAssinaturaRecorrente = async (opts) => {
        subscriptionCalls.push(opts);
        return {
            id: `sub_test_${subscriptionCalls.length}`,
            status: 'ACTIVE',
            billingType: 'CREDIT_CARD',
            invoiceUrl: `https://sandbox.asaas.com/i/pay_sub_${subscriptionCalls.length}`,
            firstPayment: {
                id: `pay_sub_${subscriptionCalls.length}`,
                status: opts.creditCard ? 'CONFIRMED' : 'PENDING',
                invoiceUrl: `https://sandbox.asaas.com/i/pay_sub_${subscriptionCalls.length}`
            },
            creditCard: opts.creditCard ? { creditCardBrand: 'VISA', creditCardNumber: '4242' } : null,
            is_mock: true
        };
    };
    whatsappService.sendTextMessage = async (phone, text, tipo) => {
        waCalls.push({ phone, text, tipo });
        if (waShouldFail) {
            return { success: false, error: 'Sessão WhatsApp desconectada' };
        }
        return { success: true };
    };

    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        const alunoToken = jwt.sign({ id: 50, aluno_id: 50, cargo: 'aluno', email: 'carlos@test.com' }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '10m' });
        const profToken = jwt.sign({ id: 21, cargo: 'professor', nome: 'Professor' }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '10m' });
        const adminToken = jwt.sign({ id: 1, cargo: 'admin', nome: 'Admin' }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '10m' });

        // 2.1 Portal do Aluno: 401 sem autenticação
        assert.equal((await fetch(`${baseUrl}/api/aluno/planos-disponiveis`)).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/aluno/contratar-plano`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ plano_id: 3, forma_pagamento: 'pix' })
        })).status, 401);

        // 2.2 Portal do Aluno: aceita apenas PIX ou Cartão (rejeita boleto/dinheiro/inválido -> 400)
        for (const formaProibida of ['boleto', 'dinheiro', 'cartao_debito', 'invalida']) {
            const badPayRes = await fetch(`${baseUrl}/api/aluno/contratar-plano`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${alunoToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ plano_id: 3, forma_pagamento: formaProibida, dia_vencimento: 10 })
            });
            assert.equal(badPayRes.status, 400, `Aluno não deve poder selecionar ${formaProibida}`);
        }

        // 2.3 Portal do Aluno: contrata plano com Cartão + Débito Recorrente e ignora valor_acordado adulterado
        const hireRes = await fetch(`${baseUrl}/api/aluno/contratar-plano`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${alunoToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                plano_id: 3,
                forma_pagamento: 'cartao_credito',
                debito_recorrente: true,
                dia_vencimento: 15,
                valor_acordado: 1.00
            })
        });
        assert.equal(hireRes.status, 201);
        const hireBody = await hireRes.json();
        assert.equal(hireBody.success, true);
        assert.equal(hireBody.data.valor_mensal, 199.9);
        assert.equal(hireBody.data.forma_pagamento, 'cartao_credito');
        assert.equal(hireBody.data.debito_recorrente, true);
        assert.ok(hireBody.data.fatura_id > 0);
        // Parâmetros INSERT INTO matriculas: [alunoId, planoId, diaVenc, valorFinal, descontoMotivo, formaFinal, debitoRecFlag]
        assert.equal(matriculaInserts[0][3], 199.9);
        assert.equal(matriculaInserts[0][5], 'cartao_credito');
        assert.equal(matriculaInserts[0][6], 1);

        // 2.3b Recuperação automática do código PIX quando fatura já tem cobrança sem copia e cola
        const pixRecoverRes = await fetch(`${baseUrl}/api/aluno/faturas/78/gerar-asaas`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${alunoToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ billing_type: 'PIX' })
        });
        assert.equal(pixRecoverRes.status, 200);
        const pixRecoverBody = await pixRecoverRes.json();
        assert.equal(pixRecoverBody.success, true);
        assert.ok(pixRecoverBody.data.asaas_pix_copia_cola.includes('br.gov.bcb.pix'));
        assert.equal(pixRecoverBody.data.asaas_pix_qrcode, 'BASE64_QR_RECOVERED');

        // 2.4 Auto-cadastro com plano, Cartão e Débito Recorrente
        const cadRes = await fetch(`${baseUrl}/api/auth/cadastro-aluno`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                nome: 'Ana',
                sobrenome: 'Lopes',
                data_nascimento: '1997-04-20',
                genero: 'F',
                email: 'ana.plano@procombate.com',
                senha: 'segredo123',
                telefone_whatsapp: '11998765432',
                foto_perfil_url: '/uploads/alunos/ana.jpg',
                plano_id: 3,
                forma_pagamento: 'cartao_credito',
                debito_recorrente: true,
                dia_vencimento: 10
            })
        });
        assert.equal(cadRes.status, 201);
        const cadBody = await cadRes.json();
        assert.equal(cadBody.success, true);
        assert.equal(cadBody.forma_pagamento, 'cartao_credito');
        assert.equal(cadBody.debito_recorrente, true);
        assert.ok(cadBody.matricula_id > 0);
        assert.ok(cadBody.fatura_id > 0);

        // 2.5 Aluno paga fatura com cartão ativando débito recorrente (cria assinatura Asaas)
        const payCardSubRes = await fetch(`${baseUrl}/api/aluno/faturas/77/pagar-cartao`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${alunoToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                numero_cartao: '4111111111114242',
                nome_impresso: 'CARLOS TESTE',
                mes_validade: '12',
                ano_validade: '2030',
                cvv: '123',
                debito_recorrente: true
            })
        });
        assert.equal(payCardSubRes.status, 200);
        const payCardSubBody = await payCardSubRes.json();
        assert.equal(payCardSubBody.success, true);
        assert.equal(payCardSubBody.debito_recorrente, true);
        assert.equal(payCardSubBody.asaas_subscription_id, 'sub_test_1');

        // 2.6 Admin Link de Pagamento no Cartão: RBAC estrito (401/403) + modo recorrente + envio WhatsApp
        assert.equal((await fetch(`${baseUrl}/api/faturas/77/link-cartao`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/faturas/77/link-cartao`, { method: 'POST', headers: { Authorization: `Bearer ${profToken}`, 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
        assert.equal((await fetch(`${baseUrl}/api/faturas/77/link-cartao`, { method: 'POST', headers: { Authorization: `Bearer ${alunoToken}`, 'Content-Type': 'application/json' }, body: '{}' })).status, 403);

        const linkOkRes = await fetch(`${baseUrl}/api/faturas/77/link-cartao`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ enviar_whatsapp: true, debito_recorrente: true })
        });
        assert.equal(linkOkRes.status, 200);
        const linkOkBody = await linkOkRes.json();
        assert.equal(linkOkBody.success, true);
        assert.equal(linkOkBody.data.asaas_billing_type, 'CREDIT_CARD');
        assert.equal(linkOkBody.data.debito_recorrente, true);
        assert.equal(linkOkBody.data.asaas_subscription_id, 'sub_test_2');
        assert.equal(linkOkBody.data.asaas_invoice_url, 'https://sandbox.asaas.com/i/pay_sub_2');
        assert.ok(linkOkBody.data.mensagem_whatsapp.includes('Débito Recorrente'));
        assert.equal(linkOkBody.data.whatsapp_enviado, true);
        assert.equal(waCalls.length, 1);
        assert.equal(waCalls[0].tipo, 'link_pagamento_cartao');

        // Quando WhatsApp falha, ainda retorna HTTP 200 com o link avulso disponível
        waShouldFail = true;
        const linkWaFailRes = await fetch(`${baseUrl}/api/faturas/77/link-cartao`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ enviar_whatsapp: true, debito_recorrente: false })
        });
        assert.equal(linkWaFailRes.status, 200);
        const linkWaFailBody = await linkWaFailRes.json();
        assert.equal(linkWaFailBody.success, true);
        assert.equal(linkWaFailBody.data.whatsapp_enviado, false);
        assert.equal(linkWaFailBody.data.debito_recorrente, false);
        assert.ok(linkWaFailBody.data.whatsapp_erro);
        assert.equal(linkWaFailBody.data.asaas_invoice_url, 'https://sandbox.asaas.com/i/pay_CREDIT_CARD_77');
    } finally {
        server.close();
        pool.query = origPoolQuery;
        pool.getConnection = origGetConnection;
        whatsappService.sendTextMessage = origSendWhatsApp;
        notificationConfigService.dispatchEvent = origDispatchEvent;
        emailService.sendVerificationEmail = origSendVerificationEmail;
        asaasService.criarOuBuscarCliente = origCriarCliente;
        asaasService.criarCobranca = origCriarCobranca;
        asaasService.cancelarCobranca = origCancelarCobranca;
        asaasService.obterPixQrCode = origObterPixQrCode;
        asaasService.criarAssinaturaRecorrente = origCriarAssinatura;
        asaasService.cancelarAssinatura = origCancelarAssinatura;
    }

    // 3. Contratos e compilação frontend (aluno apenas Cartão ou PIX + débito recorrente)
    const cadHtml = fs.readFileSync(path.join(__dirname, '../public/cadastro.html'), 'utf8');
    const painelHtml = fs.readFileSync(path.join(__dirname, '../public/painel-aluno.html'), 'utf8');
    const cadJs = fs.readFileSync(path.join(__dirname, '../public/js/cadastro.js'), 'utf8');
    const painelJs = fs.readFileSync(path.join(__dirname, '../public/js/painel-aluno.js'), 'utf8');
    const planosJs = fs.readFileSync(path.join(__dirname, '../public/js/planos.js'), 'utf8');
    const alunoDetJs = fs.readFileSync(path.join(__dirname, '../public/js/aluno-detalhes.js'), 'utf8');
    const alunosJs = fs.readFileSync(path.join(__dirname, '../public/js/alunos.js'), 'utf8');

    assert.ok(cadHtml.includes('id="cad-plano-id"'));
    assert.ok(cadHtml.includes('id="cad-forma-pagamento"'));
    assert.ok(cadHtml.includes('id="cad-debito-recorrente"'));
    assert.equal(cadHtml.includes('value="boleto"'), false);
    assert.equal(cadHtml.includes('value="dinheiro"'), false);
    assert.ok(painelHtml.includes('id="modal-escolher-plano-aluno"'));
    assert.ok(painelHtml.includes('id="btn-portal-escolher-plano"'));
    assert.ok(painelHtml.includes('id="portal-plano-debito-recorrente"'));
    assert.equal(painelHtml.includes('data-forma="boleto"'), false);
    assert.equal(painelHtml.includes('data-forma="dinheiro"'), false);
    assert.ok(painelJs.includes('id="cc-debito-recorrente-mens"'));
    assert.ok(planosJs.includes('abrirModalLinkCartao'));
    assert.ok(alunoDetJs.includes('ensureNovaMatriculaPaymentControls'));
    assert.ok(alunoDetJs.includes('nova-mat-debito-recorrente'));
    assert.ok(alunosJs.includes('ensureNovoAlunoPaymentControls'));
    assert.ok(alunosJs.includes('aluno-debito-recorrente'));

    for (const [name, src] of [
        ['cadastro.js', cadJs],
        ['painel-aluno.js', painelJs],
        ['planos.js', planosJs],
        ['aluno-detalhes.js', alunoDetJs],
        ['alunos.js', alunosJs]
    ]) {
        assert.doesNotThrow(() => new Function(src), `Script ${name} deve compilar sem erros de sintaxe`);
    }
});

test('Regras de Domínio & Segurança da API: Dossiê 360 cartão Asaas direto, reabertura manual e no-cache JS', async () => {
    const jwt = require('jsonwebtoken');
    const pool = require('../db/connection');
    const MatriculaService = require('../services/matriculaService');
    const asaasService = require('../services/asaasService');
    const notificationConfigService = require('../services/notificationConfigService');

    const origPoolQuery = pool.query;
    const origEnsureSchema = MatriculaService.ensurePaymentSchema;
    const origCriarCliente = asaasService.criarOuBuscarCliente;
    const origPagarComCartao = asaasService.pagarComCartao;
    const origCriarAssinatura = asaasService.criarAssinaturaRecorrente;
    const origCancelarCobranca = asaasService.cancelarCobranca;
    const origCancelarAssinatura = asaasService.cancelarAssinatura;
    const origDispatchEvent = notificationConfigService.dispatchEvent;

    const faturaUpdates = [];
    const matriculaUpdates = [];
    let fatura90 = {
        id: 90,
        matricula_id: 22,
        aluno_id: 80,
        competencia: '2026-12',
        valor_original: 220,
        data_vencimento: '2026-12-28',
        status: 'pendente',
        asaas_customer_id: 'cus_admin_test',
        asaas_payment_id: null,
        asaas_status: null,
        matricula_debito_recorrente: 0,
        asaas_subscription_id: null,
        nome_completo: 'Anna Cardoso',
        email: 'anna@test.com',
        cpf: '12345678909',
        telefone_whatsapp: '(11) 99999-8888',
        plano_nome: 'Muay Thai Full',
        periodicidade_meses: 1
    };

    const fatura91Manual = {
        id: 91,
        status: 'pago',
        data_vencimento: '2099-01-15',
        asaas_payment_id: null,
        asaas_status: 'RECEIVED_MANUALLY'
    };

    const fatura92Online = {
        id: 92,
        status: 'pago',
        data_vencimento: '2026-12-15',
        asaas_payment_id: 'pay_real_asaas_92',
        asaas_status: 'CONFIRMED'
    };

    MatriculaService.ensurePaymentSchema = async () => {};
    notificationConfigService.dispatchEvent = () => Promise.resolve({ ok: true });
    asaasService.criarOuBuscarCliente = async () => ({ id: 'cus_admin_test' });
    asaasService.cancelarCobranca = async () => ({ deleted: true });
    asaasService.cancelarAssinatura = async () => ({ deleted: true });
    asaasService.pagarComCartao = async () => ({
        id: 'pay_card_admin_90',
        status: 'CONFIRMED',
        creditCard: { creditCardBrand: 'MASTERCARD', creditCardNumber: '4242' }
    });
    asaasService.criarAssinaturaRecorrente = async () => ({
        id: 'sub_admin_90',
        status: 'ACTIVE',
        firstPayment: { id: 'pay_sub_admin_90', status: 'CONFIRMED' },
        creditCard: { creditCardBrand: 'VISA', creditCardNumber: '1111' }
    });

    pool.query = async (sql, params = []) => {
        const upper = String(sql).toUpperCase();
        if (upper.includes('FROM FATURAS F') && upper.includes('WHERE F.ID = ?')) {
            return [[{ ...fatura90 }]];
        }
        if (upper.includes('SELECT ID, STATUS, DATA_VENCIMENTO, ASAAS_PAYMENT_ID, ASAAS_STATUS FROM FATURAS WHERE ID = ?')) {
            const target = Number(params[0]);
            if (target === 91) return [[{ ...fatura91Manual }]];
            if (target === 92) return [[{ ...fatura92Online }]];
            return [[]];
        }
        if (upper.includes('UPDATE FATURAS SET') && upper.includes("ASAAS_STATUS = 'CONFIRMED'")) {
            faturaUpdates.push({ sql, params });
            fatura90.status = 'pago';
            fatura90.asaas_status = 'CONFIRMED';
            fatura90.asaas_payment_id = params[1];
            return [{ affectedRows: 1 }];
        }
        if (upper.includes('UPDATE FATURAS SET') && upper.includes('DATA_PAGAMENTO = NULL')) {
            fatura91Manual.status = params[0];
            fatura91Manual.asaas_status = null;
            return [{ affectedRows: 1 }];
        }
        if (upper.includes('UPDATE MATRICULAS SET')) {
            matriculaUpdates.push({ sql, params });
            return [{ affectedRows: 1 }];
        }
        return [[]];
    };

    const secret = process.env.JWT_SECRET || 'test_secret';
    const adminToken = jwt.sign({ id: 1, cargo: 'admin', nome: 'Admin' }, secret, { expiresIn: '1h' });
    const recepToken = jwt.sign({ id: 2, cargo: 'recepcao', nome: 'Recepcao' }, secret, { expiresIn: '1h' });
    const profToken = jwt.sign({ id: 3, cargo: 'professor', nome: 'Prof' }, secret, { expiresIn: '1h' });
    const alunoToken = jwt.sign({ id: 80, aluno_id: 80, cargo: 'aluno', nome: 'Anna' }, secret, { expiresIn: '1h' });

    const server = app.listen(0);
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        // 1. RBAC de cobrança direta no cartão pelo Admin/Recepção
        assert.equal((await fetch(`${baseUrl}/api/faturas/90/pagar-cartao`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/faturas/90/pagar-cartao`, { method: 'POST', headers: { Authorization: `Bearer ${profToken}`, 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
        assert.equal((await fetch(`${baseUrl}/api/faturas/90/pagar-cartao`, { method: 'POST', headers: { Authorization: `Bearer ${alunoToken}`, 'Content-Type': 'application/json' }, body: '{}' })).status, 403);

        // 2. Validação de dados obrigatórios do cartão
        const invalidCardRes = await fetch(`${baseUrl}/api/faturas/90/pagar-cartao`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ nome_impresso: 'ANNA CARDOSO', numero_cartao: '123', mes_validade: '13', ano_validade: '2030', cvv: '123' })
        });
        assert.equal(invalidCardRes.status, 400);

        // 3. Pagamento avulso aprovado via Asaas pela equipe (recepcao ou admin)
        const payAvulsoRes = await fetch(`${baseUrl}/api/faturas/90/pagar-cartao`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${recepToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                nome_impresso: 'ANNA CARDOSO',
                numero_cartao: '5555444433334242',
                mes_validade: '08',
                ano_validade: '2030',
                cvv: '321',
                debito_recorrente: false
            })
        });
        assert.equal(payAvulsoRes.status, 200);
        const payAvulsoBody = await payAvulsoRes.json();
        assert.equal(payAvulsoBody.success, true);
        assert.equal(payAvulsoBody.pago, true);
        assert.equal(payAvulsoBody.origem_pagamento, 'online');
        assert.equal(payAvulsoBody.debito_recorrente, false);
        assert.equal(payAvulsoBody.detalhes.ultimos4, '4242');

        // 4. Pagamento com ativação de Débito Recorrente (assinatura mensal)
        fatura90.status = 'pendente';
        fatura90.asaas_status = null;
        fatura90.asaas_payment_id = null;
        const payRecRes = await fetch(`${baseUrl}/api/faturas/90/pagar-cartao`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                nome_impresso: 'ANNA CARDOSO',
                numero_cartao: '4111111111111111',
                mes_validade: '09',
                ano_validade: '2031',
                cvv: '999',
                debito_recorrente: true
            })
        });
        assert.equal(payRecRes.status, 200);
        const payRecBody = await payRecRes.json();
        assert.equal(payRecBody.success, true);
        assert.equal(payRecBody.debito_recorrente, true);
        assert.equal(payRecBody.asaas_subscription_id, 'sub_admin_90');
        assert.ok(matriculaUpdates.some((u) => String(u.sql).includes('debito_recorrente = 1')));

        // 5. Reabertura de baixa manual: RBAC admin-only + proteção contra reabertura de pagamento online
        assert.equal((await fetch(`${baseUrl}/api/faturas/91/reabrir`, { method: 'PATCH' })).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/faturas/91/reabrir`, { method: 'PATCH', headers: { Authorization: `Bearer ${recepToken}` } })).status, 403);
        assert.equal((await fetch(`${baseUrl}/api/faturas/91/reabrir`, { method: 'PATCH', headers: { Authorization: `Bearer ${alunoToken}` } })).status, 403);

        const blockOnlineRes = await fetch(`${baseUrl}/api/faturas/92/reabrir`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(blockOnlineRes.status, 400);

        const reabrirOkRes = await fetch(`${baseUrl}/api/faturas/91/reabrir`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(reabrirOkRes.status, 200);
        const reabrirOkBody = await reabrirOkRes.json();
        assert.equal(reabrirOkBody.success, true);
        assert.equal(reabrirOkBody.status, 'pendente');

        // 6. Cache-Control no-cache para /js e /admin
        const jsRes = await fetch(`${baseUrl}/js/planos.js`);
        assert.equal(jsRes.status, 200);
        assert.ok(String(jsRes.headers.get('cache-control') || '').includes('no-cache'));

        const adminHtmlRes = await fetch(`${baseUrl}/admin`);
        assert.equal(adminHtmlRes.status, 200);
        assert.ok(String(adminHtmlRes.headers.get('cache-control') || '').includes('no-cache'));
    } finally {
        server.close();
        pool.query = origPoolQuery;
        MatriculaService.ensurePaymentSchema = origEnsureSchema;
        asaasService.criarOuBuscarCliente = origCriarCliente;
        asaasService.pagarComCartao = origPagarComCartao;
        asaasService.criarAssinaturaRecorrente = origCriarAssinatura;
        asaasService.cancelarCobranca = origCancelarCobranca;
        asaasService.cancelarAssinatura = origCancelarAssinatura;
        notificationConfigService.dispatchEvent = origDispatchEvent;
    }

    // 7. Contratos frontend (Dossiê 360° e Modal de Baixa abrem Asaas no Cartão de Crédito + cache-busting)
    const planosJs = fs.readFileSync(path.join(__dirname, '../public/js/planos.js'), 'utf8');
    const alunoDetJs = fs.readFileSync(path.join(__dirname, '../public/js/aluno-detalhes.js'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const serverJs = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');

    assert.ok(planosJs.includes('baixa-cartao-asaas-box'));
    assert.ok(planosJs.includes('asaas_cobranca'));
    assert.ok(planosJs.includes('manual_maquininha'));
    assert.ok(planosJs.includes("metodo_pagamento === 'cartao_credito' && modoCartao !== 'manual_maquininha'"));
    assert.ok(planosJs.includes('submitCobrancaCartaoDireto'));
    assert.ok(planosJs.includes('/pagar-cartao'));
    assert.ok(planosJs.includes('reabrirFaturaManual'));
    assert.ok(planosJs.includes('/reabrir'));
    assert.ok(alunoDetJs.includes('PlanosModule.reabrirFaturaManual'));
    assert.ok(alunoDetJs.includes('debitoRecorrente: Boolean(this.currentMatricula?.debito_recorrente)'));
    assert.ok(indexHtml.includes('/js/aluno-detalhes.js?v=3.4'));
    assert.ok(indexHtml.includes('/js/alunos.js?v=6.3'));
    assert.ok(indexHtml.includes('/js/planos.js?v=5.2'));
    assert.ok(serverJs.includes("'/js', '/css'"));
    assert.doesNotThrow(() => new Function(planosJs), 'planos.js deve compilar sem erros de sintaxe');
    assert.doesNotThrow(() => new Function(alunoDetJs), 'aluno-detalhes.js deve compilar sem erros de sintaxe');
});

test('Regras de Domínio & Segurança da API: Deduplicação de notificações em pagamentos Asaas e Manuais', async () => {
    const jwt = require('jsonwebtoken');
    const pool = require('../db/connection');
    const MatriculaService = require('../services/matriculaService');
    const asaasService = require('../services/asaasService');
    const notificationConfigService = require('../services/notificationConfigService');
    const emailService = require('../services/emailService');
    const whatsappService = require('../services/whatsappService');

    const origPoolQuery = pool.query;
    const origEnsureSchema = MatriculaService.ensurePaymentSchema;
    const origIsValidWebhookToken = asaasService.isValidWebhookToken;
    const origConsultarCobranca = asaasService.consultarCobranca;
    const origCriarCliente = asaasService.criarOuBuscarCliente;
    const origPagarComCartao = asaasService.pagarComCartao;
    const origCancelarCobranca = asaasService.cancelarCobranca;
    const origDispatchEvent = notificationConfigService.dispatchEvent.bind(notificationConfigService);
    const origGetConfig = notificationConfigService.getConfig.bind(notificationConfigService);
    const origSendNotificationEmail = emailService.sendNotificationEmail;
    const origNotifyAluno = whatsappService.notifyAluno;
    const origSendTextMessage = whatsappService.sendTextMessage;
    const origNotifyManual = require('../services/paymentReconciliationService').notifyAsaasManualSettlement;
    const paymentReconciliationService = require('../services/paymentReconciliationService');

    const dispatchedEvents = [];
    const createFat = (id, paymentId) => ({
        id,
        matricula_id: 30,
        aluno_id: 95,
        competencia: '2026-12',
        valor_original: 200,
        data_vencimento: '2099-01-20',
        status: 'pendente',
        asaas_customer_id: 'cus_dedupe_95',
        asaas_payment_id: paymentId,
        asaas_status: 'PENDING',
        matricula_debito_recorrente: 0,
        asaas_subscription_id: null,
        nome_completo: 'Teste Dedupe',
        email: 'dedupe@test.com',
        cpf: '12345678909',
        telefone_whatsapp: '(11) 99999-1111',
        plano_nome: 'Plano Mensal',
        periodicidade_meses: 1
    });

    const faturasDb = {
        301: createFat(301, 'pay_dup_wh_301'),
        302: createFat(302, 'pay_dup_card_302'),
        303: createFat(303, 'pay_dup_poll_303'),
        304: createFat(304, null)
    };
    const convitesDb = {
        401: {
            id: 401,
            aluno_id: 95,
            status: 'aceito',
            valor: 150,
            asaas_payment_id: 'pay_dup_exame_401',
            asaas_billing_type: 'PIX',
            asaas_status: 'PENDING',
            evento_titulo: 'Exame Dezembro'
        }
    };

    MatriculaService.ensurePaymentSchema = async () => {};
    asaasService.isValidWebhookToken = () => true;
    asaasService.criarOuBuscarCliente = async () => ({ id: 'cus_dedupe_95' });
    asaasService.cancelarCobranca = async () => ({ deleted: true });
    paymentReconciliationService.notifyAsaasManualSettlement = async () => ({ alreadyPaidOnline: false, asaasClosedInCash: false });

    notificationConfigService.dispatchEvent = async (eventKey, context = {}) => {
        if (context && context.dedupeKey) {
            const acquired = notificationConfigService.acquireDedupeKey(context.dedupeKey, context.dedupeTtlMs);
            if (!acquired) {
                return { skipped: true, duplicate: true };
            }
        }
        dispatchedEvents.push({ eventKey, dedupeKey: context.dedupeKey || null, alunoId: context.alunoId });
        return { ok: true };
    };

    pool.query = async (sql, params = []) => {
        const upper = String(sql).toUpperCase();

        // Find fatura by payment_id
        if (upper.includes('FROM FATURAS WHERE ASAAS_PAYMENT_ID = ?')) {
            const pid = String(params[0] || '');
            const found = Object.values(faturasDb).find((f) => f.asaas_payment_id === pid);
            return [found ? [{ ...found }] : []];
        }
        // Find convite by payment_id
        if (upper.includes('FROM EVENTO_GRADUACAO_CONVITES C') && upper.includes('WHERE C.ASAAS_PAYMENT_ID = ?')) {
            const pid = String(params[0] || '');
            const found = Object.values(convitesDb).find((c) => c.asaas_payment_id === pid);
            return [found ? [{ ...found }] : []];
        }
        // Find fatura by id (admin card, manual, portal, polling)
        if (upper.includes('FROM FATURAS F') && upper.includes('WHERE F.ID = ?')) {
            const fid = Number(params[0]);
            return [faturasDb[fid] ? [{ ...faturasDb[fid] }] : []];
        }
        if (upper.includes('FROM FATURAS') && upper.includes('WHERE ID = ?')) {
            const fid = Number(params[0]);
            return [faturasDb[fid] ? [{ ...faturasDb[fid] }] : []];
        }

        // Atomic UPDATE faturas (simulate MySQL lock + WHERE id = ? AND status != 'pago')
        if (upper.includes('UPDATE FATURAS SET') && upper.includes("STATUS = 'PAGO'") && upper.includes("STATUS != 'PAGO'")) {
            const fid = Number(params[params.length - 1]);
            const row = faturasDb[fid];
            if (!row || row.status === 'pago') {
                return [{ affectedRows: 0 }];
            }
            row.status = 'pago';
            row.asaas_status = upper.includes('RECEIVED_MANUALLY') ? 'RECEIVED_MANUALLY' : 'CONFIRMED';
            return [{ affectedRows: 1 }];
        }

        // Atomic UPDATE convite
        if (upper.includes('UPDATE EVENTO_GRADUACAO_CONVITES SET') && upper.includes("STATUS = 'PAGO'") && upper.includes("STATUS != 'PAGO'")) {
            const cid = Number(params[params.length - 1]);
            const row = convitesDb[cid];
            if (!row || row.status === 'pago') {
                return [{ affectedRows: 0 }];
            }
            row.status = 'pago';
            row.asaas_status = 'RECEIVED';
            return [{ affectedRows: 1 }];
        }

        // Reabrir fatura
        if (upper.includes('UPDATE FATURAS SET') && upper.includes('DATA_PAGAMENTO = NULL')) {
            const fid = Number(params[1]);
            if (faturasDb[fid]) {
                faturasDb[fid].status = params[0];
                faturasDb[fid].asaas_status = null;
                return [{ affectedRows: 1 }];
            }
            return [{ affectedRows: 0 }];
        }

        return [{ affectedRows: 1 }];
    };

    const secret = process.env.JWT_SECRET || 'test_secret';
    const adminToken = jwt.sign({ id: 1, cargo: 'admin', nome: 'Admin' }, secret, { expiresIn: '1h' });
    const alunoToken = jwt.sign({ id: 95, aluno_id: 95, cargo: 'aluno', nome: 'Teste Dedupe' }, secret, { expiresIn: '1h' });

    const server = app.listen(0);
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        notificationConfigService.clearDedupeKey('pagamento_mensalidade:fatura:301');
        notificationConfigService.clearDedupeKey('pagamento_mensalidade:fatura:302');
        notificationConfigService.clearDedupeKey('pagamento_mensalidade:fatura:303');
        notificationConfigService.clearDedupeKey('pagamento_mensalidade:fatura:304');
        notificationConfigService.clearDedupeKey('pagamento_exame:convite:401');

        // 1. Webhooks Asaas simultâneos nas 3 URLs para a mesma fatura 301 -> apenas 1 notificação!
        const whPayloadFat = JSON.stringify({
            event: 'PAYMENT_RECEIVED',
            payment: { id: 'pay_dup_wh_301', billingType: 'PIX', value: 200, status: 'RECEIVED' }
        });
        const whFatResponses = await Promise.all([
            fetch(`${baseUrl}/api/faturas/webhook-asaas`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: whPayloadFat }),
            fetch(`${baseUrl}/api/exames/webhook-asaas`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: whPayloadFat }),
            fetch(`${baseUrl}/api/webhook/asaas`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: whPayloadFat })
        ]);
        for (const r of whFatResponses) assert.equal(r.status, 200);
        assert.equal(dispatchedEvents.filter((e) => e.dedupeKey === 'pagamento_mensalidade:fatura:301').length, 1);

        // 2. Webhooks Asaas simultâneos para o mesmo exame 401 -> apenas 1 notificação!
        const whPayloadEx = JSON.stringify({
            event: 'PAYMENT_CONFIRMED',
            payment: { id: 'pay_dup_exame_401', billingType: 'CREDIT_CARD', value: 150, status: 'CONFIRMED' }
        });
        const whExResponses = await Promise.all([
            fetch(`${baseUrl}/api/exames/webhook-asaas`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: whPayloadEx }),
            fetch(`${baseUrl}/api/faturas/webhook-asaas`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: whPayloadEx })
        ]);
        for (const r of whExResponses) assert.equal(r.status, 200);
        assert.equal(dispatchedEvents.filter((e) => e.dedupeKey === 'pagamento_exame:convite:401').length, 1);

        // 3. Corrida entre cobrança direta no cartão (Admin/Aluno) e webhook PAYMENT_CONFIRMED para fatura 302 -> apenas 1 notificação!
        asaasService.pagarComCartao = async () => {
            // Simula webhook chegando enquanto a chamada de cartão ainda está em voo
            await fetch(`${baseUrl}/api/webhook/asaas`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    event: 'PAYMENT_CONFIRMED',
                    payment: { id: 'pay_dup_card_302', billingType: 'CREDIT_CARD', value: 200, status: 'CONFIRMED' }
                })
            });
            return {
                id: 'pay_dup_card_302',
                status: 'CONFIRMED',
                creditCard: { creditCardBrand: 'VISA', creditCardNumber: '4242' }
            };
        };
        const directCardRes = await fetch(`${baseUrl}/api/faturas/302/pagar-cartao`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                nome_impresso: 'TESTE DEDUPE',
                numero_cartao: '4111111111114242',
                mes_validade: '10',
                ano_validade: '2030',
                cvv: '123',
                debito_recorrente: false
            })
        });
        assert.equal(directCardRes.status, 200);
        assert.equal(dispatchedEvents.filter((e) => e.dedupeKey === 'pagamento_mensalidade:fatura:302').length, 1);

        // 4. Polling PIX/Boleto do aluno (/verificar-asaas) ganha do webhook -> notifica 1 vez no polling e 0 no webhook posterior!
        asaasService.consultarCobranca = async () => ({ id: 'pay_dup_poll_303', status: 'RECEIVED', billingType: 'PIX', value: 200 });
        const pollRes = await fetch(`${baseUrl}/api/aluno/faturas/303/verificar-asaas`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${alunoToken}`, 'Content-Type': 'application/json' },
            body: '{}'
        });
        assert.equal(pollRes.status, 200);
        assert.equal((await pollRes.json()).pago, true);

        await fetch(`${baseUrl}/api/webhook/asaas`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                event: 'PAYMENT_RECEIVED',
                payment: { id: 'pay_dup_poll_303', billingType: 'PIX', value: 200, status: 'RECEIVED' }
            })
        });
        assert.equal(dispatchedEvents.filter((e) => e.dedupeKey === 'pagamento_mensalidade:fatura:303').length, 1);

        // 5. Duplo clique em Baixa Manual (PATCH /pagar) -> apenas 1 notificação; após Reabrir, volta a notificar 1 vez
        const [m1, m2] = await Promise.all([
            fetch(`${baseUrl}/api/faturas/304/pagar`, { method: 'PATCH', headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ metodo_pagamento: 'dinheiro' }) }),
            fetch(`${baseUrl}/api/faturas/304/pagar`, { method: 'PATCH', headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ metodo_pagamento: 'dinheiro' }) })
        ]);
        assert.equal(m1.status, 200);
        assert.equal(m2.status, 200);
        assert.equal(dispatchedEvents.filter((e) => e.dedupeKey === 'pagamento_mensalidade:fatura:304').length, 1);

        const reopenRes = await fetch(`${baseUrl}/api/faturas/304/reabrir`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(reopenRes.status, 200);

        const mAfterReopen = await fetch(`${baseUrl}/api/faturas/304/pagar`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ metodo_pagamento: 'pix' })
        });
        assert.equal(mAfterReopen.status, 200);
        assert.equal(dispatchedEvents.filter((e) => e.dedupeKey === 'pagamento_mensalidade:fatura:304').length, 2);

        // 6. Teste unitário real de notificationConfigService.dispatchEvent com e-mail e WhatsApp
        notificationConfigService.dispatchEvent = origDispatchEvent;
        notificationConfigService.clearDedupeKey('unit:dedupe:555');
        let emailCount = 0;
        let waAlunoCount = 0;
        let waAdminCount = 0;
        notificationConfigService.getConfig = async () => ({
            portal_url: 'https://gestor.procombate.com',
            incluir_link_padrao: false,
            admin_whatsapp: '5511999990000',
            admin_email: 'admin@test.com',
            regras: {
                pagamento_mensalidade: {
                    aluno_whatsapp: true,
                    aluno_email: true,
                    admin_whatsapp: true,
                    admin_email: true,
                    incluir_link: false
                }
            }
        });
        emailService.sendNotificationEmail = async () => { emailCount++; return { sent: true }; };
        whatsappService.notifyAluno = async () => { waAlunoCount++; return { success: true }; };
        whatsappService.sendTextMessage = async () => { waAdminCount++; return { success: true }; };

        await Promise.all([
            notificationConfigService.dispatchEvent('pagamento_mensalidade', {
                alunoId: 95,
                aluno: { id: 95, nome_completo: 'Teste Dedupe', email: 'dedupe@test.com', telefone_whatsapp: '11999991111' },
                dedupeKey: 'unit:dedupe:555',
                variables: { valor: 'R$ 200,00', metodo: 'PIX' }
            }),
            notificationConfigService.dispatchEvent('pagamento_mensalidade', {
                alunoId: 95,
                aluno: { id: 95, nome_completo: 'Teste Dedupe', email: 'dedupe@test.com', telefone_whatsapp: '11999991111' },
                dedupeKey: 'unit:dedupe:555',
                variables: { valor: 'R$ 200,00', metodo: 'PIX' }
            })
        ]);
        assert.equal(emailCount, 2, 'Deve enviar 1 email ao aluno + 1 email ao admin (nunca dobrado)');
        assert.equal(waAlunoCount, 1, 'Deve enviar 1 WhatsApp ao aluno');
        assert.equal(waAdminCount, 1, 'Deve enviar 1 WhatsApp ao admin');
    } finally {
        server.close();
        pool.query = origPoolQuery;
        MatriculaService.ensurePaymentSchema = origEnsureSchema;
        asaasService.isValidWebhookToken = origIsValidWebhookToken;
        asaasService.consultarCobranca = origConsultarCobranca;
        asaasService.criarOuBuscarCliente = origCriarCliente;
        asaasService.pagarComCartao = origPagarComCartao;
        asaasService.cancelarCobranca = origCancelarCobranca;
        paymentReconciliationService.notifyAsaasManualSettlement = origNotifyManual;
        notificationConfigService.dispatchEvent = origDispatchEvent;
        notificationConfigService.getConfig = origGetConfig;
        emailService.sendNotificationEmail = origSendNotificationEmail;
        whatsappService.notifyAluno = origNotifyAluno;
        whatsappService.sendTextMessage = origSendTextMessage;
    }

    // 7. Verifica se asaasService desativa notificações nativas duplicadas do Asaas ao criar/buscar cliente
    const origFetch = global.fetch;
    const origApiKey = asaasService.apiKey;
    const origIsConfigured = asaasService.isConfigured;
    const asaasCalls = [];
    asaasService.apiKey = 'asaas_live_unit_test_key';
    asaasService.isConfigured = () => true;
    global.fetch = async (url, opts = {}) => {
        asaasCalls.push({ url: String(url), method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
        if (String(url).includes('/customers?') && String(url).includes('11122233344')) {
            return { ok: true, json: async () => ({ data: [{ id: 'cus_exist_1', notificationDisabled: false }] }) };
        }
        if (String(url).includes('/customers?')) {
            return { ok: true, json: async () => ({ data: [] }) };
        }
        return { ok: true, json: async () => ({ id: 'cus_new_1', notificationDisabled: true }) };
    };
    try {
        await asaasService.criarOuBuscarCliente({ nome: 'Novo Cliente', email: 'novo@test.com', cpfCnpj: '99988877766', telefone: '11999990000', alunoId: 1 });
        const createCall = asaasCalls.find((c) => c.method === 'POST' && c.url.endsWith('/customers'));
        assert.ok(createCall);
        assert.equal(createCall.body.notificationDisabled, true);

        await asaasService.criarOuBuscarCliente({ nome: 'Cliente Existente', email: 'exist@test.com', cpfCnpj: '11122233344', telefone: '11999990000', alunoId: 2 });
        const putCall = asaasCalls.find((c) => c.method === 'PUT' && c.url.includes('/customers/cus_exist_1'));
        assert.ok(putCall);
        assert.equal(putCall.body.notificationDisabled, true);
    } finally {
        asaasService.apiKey = origApiKey;
        asaasService.isConfigured = origIsConfigured;
        global.fetch = origFetch;
    }
});

test('Check-in & Mensagens Automáticas: Faltas em sequência (Dossiê 360), alerta por X dias e filtro Ativos/Inativos', async () => {
    const jwt = require('jsonwebtoken');
    const pool = require('../db/connection');
    const absenceTrackingService = require('../services/absenceTrackingService');
    const notificationConfigService = require('../services/notificationConfigService');
    const whatsappService = require('../services/whatsappService');
    const emailService = require('../services/emailService');
    const { whatsappBulkQueueService } = require('../services/whatsappBulkQueueService');

    // 1. Regras puras: cálculo de faltas consecutivas e ordenação decrescente (mais faltas no topo)
    // Referência: Quinta 2026-12-10; turmas SEG,QUA,SEX
    const turmasSample = [
        { id: 1, modalidade_id: 2, dias_semana: 'SEG,QUA,SEX' }
    ];
    const ranking = absenceTrackingService.buildAbsenceRanking([
        {
            id: 1,
            nome_completo: 'Aluno Presente Hoje',
            status: 'ativo',
            modalidade_id: 2,
            modalidade_nome: 'Muay Thai',
            ultimo_checkin_data: '2026-12-10',
            data_cadastro: '2026-01-01',
            total_checkins: 20
        },
        {
            id: 2,
            nome_completo: 'Aluno Muito Faltoso',
            status: 'ativo',
            modalidade_id: 2,
            modalidade_nome: 'Muay Thai',
            ultimo_checkin_data: '2026-11-25', // faltou SEX 27, SEG 30, QUA 02, SEX 04, SEG 07, QUA 09 = 6 faltas, 15 dias
            data_cadastro: '2026-01-01',
            total_checkins: 10
        },
        {
            id: 3,
            nome_completo: 'Aluno Médio Faltoso',
            status: 'ativo',
            modalidade_id: 2,
            modalidade_nome: 'Muay Thai',
            ultimo_checkin_data: '2026-12-04', // faltou SEG 07, QUA 09 = 2 faltas, 6 dias
            data_cadastro: '2026-01-01',
            total_checkins: 15
        }
    ], turmasSample, { hojeIso: '2026-12-10' });

    assert.equal(ranking.length, 3);
    assert.equal(ranking[0].id, 2);
    assert.equal(ranking[0].faltas_consecutivas, 6);
    assert.equal(ranking[0].dias_sem_treinar, 15);
    assert.equal(ranking[0].nivel_risco, 'critico');
    assert.equal(ranking[1].id, 3);
    assert.equal(ranking[1].faltas_consecutivas, 2);
    assert.equal(ranking[1].dias_sem_treinar, 6);
    assert.equal(ranking[2].id, 1);
    assert.equal(ranking[2].faltas_consecutivas, 0);

    // 1b. Marcação de mensagem enviada por sequência de faltas e reset ao fazer novo check-in
    const alertsMapSample = new Map([
        [2, { ultimo_checkin_ref: '2026-11-25', origem: 'manual', enviado_por_nome: 'Admin', canais: 'whatsapp', enviado_em: '2026-12-08T15:00:00Z', total_no_ciclo: 1 }],
        [3, { ultimo_checkin_ref: '2026-11-01', origem: 'automatico', enviado_por_nome: 'Automático', canais: 'email', enviado_em: '2026-11-10T15:00:00Z', total_no_ciclo: 1 }]
    ]);
    const rankingMarked = absenceTrackingService.buildAbsenceRanking([
        { id: 2, nome_completo: 'Aluno Muito Faltoso', status: 'ativo', modalidade_id: 2, ultimo_checkin_data: '2026-11-25', data_cadastro: '2026-01-01' },
        { id: 3, nome_completo: 'Aluno Voltou e Faltou de Novo', status: 'ativo', modalidade_id: 2, ultimo_checkin_data: '2026-12-04', data_cadastro: '2026-01-01' }
    ], turmasSample, { hojeIso: '2026-12-10', alertsMap: alertsMapSample });
    assert.equal(rankingMarked.find(r => r.id === 2).mensagem_enviada, true, 'Deve marcar quando o último check-in coincide com a referência do envio');
    assert.equal(rankingMarked.find(r => r.id === 2).ultimo_aviso_por, 'Admin');
    assert.equal(rankingMarked.find(r => r.id === 3).mensagem_enviada, false, 'Novo check-in após o envio deve resetar a marcação para o novo ciclo de faltas');
    assert.equal(absenceTrackingService.buildAbsenceRanking([
        { id: 2, nome_completo: 'Aluno Muito Faltoso', status: 'ativo', modalidade_id: 2, ultimo_checkin_data: '2026-11-25', data_cadastro: '2026-01-01' },
        { id: 3, nome_completo: 'Aluno Voltou e Faltou de Novo', status: 'ativo', modalidade_id: 2, ultimo_checkin_data: '2026-12-04', data_cadastro: '2026-01-01' }
    ], turmasSample, { hojeIso: '2026-12-10', alertsMap: alertsMapSample, envioFiltro: 'nao_enviados' }).map(r => r.id).join(','), '3');

    // 2. Testes de API, RBAC, notificação direta, alerta automático X dias e envio para Inativos
    const origPoolQuery = pool.query;
    const origGetConfig = notificationConfigService.getConfig.bind(notificationConfigService);
    const origSaveConfig = notificationConfigService.saveConfig.bind(notificationConfigService);
    const origDispatchEvent = notificationConfigService.dispatchEvent.bind(notificationConfigService);
    const origSendWaText = whatsappService.sendTextMessage;
    const origEnsureWaCol = whatsappService.ensureWhatsAppColumn;
    const origSendNotifEmail = emailService.sendNotificationEmail;
    const origSendBulkEmails = emailService.sendBulkNotificationEmails;
    const origEnqueueCampaign = whatsappBulkQueueService.enqueueCampaign;
    const origWaStatus = whatsappService.status;
    const origWaSock = whatsappService.sock;

    let savedConfig = {
        ...notificationConfigService.buildDefaultConfig(),
        regras: {
            ...notificationConfigService.buildDefaultConfig().regras,
            alerta_faltas_consecutivas: {
                ...notificationConfigService.buildDefaultConfig().regras.alerta_faltas_consecutivas,
                ativo: true,
                dias_sem_treino: 5,
                intervalo_reenvio_dias: 7,
                aluno_whatsapp: true,
                aluno_email: true
            }
        }
    };

    const dbAlunos = [
        {
            id: 10,
            nome_completo: 'Aluno Atrasado Ativo',
            status: 'ativo',
            foto_perfil_url: null,
            telefone_whatsapp: '(11) 98888-1111',
            email: 'atrasado@test.com',
            receber_whatsapp: 1,
            data_cadastro: '2026-01-01',
            reativado_em: null,
            modalidade_id: 2,
            modalidade_nome: 'Muay Thai',
            ultimo_checkin_data: '2026-01-10', // centenas de dias atrás -> elegível >= 5 dias
            total_checkins: 5
        },
        {
            id: 11,
            nome_completo: 'Aluno Recente Ativo',
            status: 'ativo',
            foto_perfil_url: null,
            telefone_whatsapp: '(11) 97777-2222',
            email: 'recente@test.com',
            receber_whatsapp: 1,
            data_cadastro: new Date().toISOString().slice(0, 10),
            reativado_em: null,
            modalidade_id: 2,
            modalidade_nome: 'Muay Thai',
            ultimo_checkin_data: new Date().toISOString().slice(0, 10), // hoje -> 0 dias
            total_checkins: 8
        },
        {
            id: 12,
            nome_completo: 'Aluno Inativo Teste',
            status: 'inativo',
            foto_perfil_url: null,
            telefone_whatsapp: '(11) 96666-3333',
            email: 'inativo@test.com',
            receber_whatsapp: 1,
            data_cadastro: '2026-01-01',
            reativado_em: null,
            modalidade_id: 2,
            modalidade_nome: 'Muay Thai',
            ultimo_checkin_data: '2026-01-05',
            total_checkins: 2
        }
    ];

    const sentAlertsLog = [];
    const sentAlertsRecords = [];
    const autoDispatched = [];
    const manualWaCalls = [];
    const manualEmailCalls = [];
    const bulkQueriesCaptured = [];
    const bulkQueueCalls = [];

    notificationConfigService.getConfig = async () => savedConfig;
    notificationConfigService.saveConfig = async (payload) => {
        savedConfig = notificationConfigService.validateAndNormalizeConfig(payload, savedConfig);
        return savedConfig;
    };
    notificationConfigService.dispatchEvent = async (eventKey, ctx = {}) => {
        autoDispatched.push({ eventKey, alunoId: ctx.alunoId, variables: ctx.variables });
        return { ok: true };
    };

    whatsappService.ensureWhatsAppColumn = async () => {};
    whatsappService.status = 'connected';
    whatsappService.sock = { mock: true };
    whatsappService.sendTextMessage = async (phone, text, tipo) => {
        manualWaCalls.push({ phone, text, tipo });
        return { success: true };
    };
    emailService.sendNotificationEmail = async (opts) => {
        manualEmailCalls.push(opts);
        return { success: true };
    };
    emailService.sendBulkNotificationEmails = async (list) => ({
        total_destinatarios: list.length,
        enviados: list.length,
        falhas: 0
    });
    whatsappBulkQueueService.enqueueCampaign = (opts) => {
        bulkQueueCalls.push(opts);
        return {
            queued: true,
            ignorados: 0,
            campaign: { total_fila: opts.recipients.length, ignorados: 0, titulo: opts.titulo }
        };
    };

    pool.query = async (sql, params = []) => {
        const upper = String(sql).toUpperCase();
        if (upper.includes('CREATE TABLE IF NOT EXISTS ALERTAS_FALTAS_ENVIADOS')) {
            return [{}];
        }
        if (upper.includes("TABLE_NAME = 'ALERTAS_FALTAS_ENVIADOS'")) {
            return [[
                { COLUMN_NAME: 'origem' },
                { COLUMN_NAME: 'enviado_por_nome' },
                { COLUMN_NAME: 'canais' }
            ]];
        }
        if (upper.includes('FROM ALUNOS A') && upper.includes('ULTIMO_CHECKIN_DATA')) {
            let list = dbAlunos;
            if (upper.includes("A.STATUS = 'ATIVO'")) list = dbAlunos.filter(a => a.status === 'ativo');
            else if (upper.includes("A.STATUS = 'INATIVO'")) list = dbAlunos.filter(a => a.status === 'inativo');
            return [list];
        }
        if (upper.includes('FROM TURMAS') && upper.includes('ATIVO = 1')) {
            return [[{ id: 1, modalidade_id: 2, dias_semana: 'SEG,TER,QUA,QUI,SEX' }]];
        }
        if (upper.includes('MAX(DATE(DATA_HORA_CHECKIN))') && upper.includes('FROM CHECKINS')) {
            const aid = Number(params[0]);
            const found = dbAlunos.find(a => a.id === aid);
            return [[{ ultimo_checkin: found?.ultimo_checkin_data || null }]];
        }
        if (upper.includes('SELECT DISTINCT ALUNO_ID FROM ALERTAS_FALTAS_ENVIADOS')) {
            return [sentAlertsLog.map(id => ({ aluno_id: id }))];
        }
        if (upper.includes('FROM ALERTAS_FALTAS_ENVIADOS') && upper.includes('WHERE ALUNO_ID IN')) {
            const targetIds = new Set(params.map(Number));
            return [[...sentAlertsRecords].reverse().filter(r => targetIds.has(r.aluno_id))];
        }
        if (upper.includes('INSERT INTO ALERTAS_FALTAS_ENVIADOS')) {
            const rec = {
                aluno_id: Number(params[0]),
                ultimo_checkin_ref: String(params[1] || 'sem_checkin'),
                dias_sem_treinar: Number(params[2] || 0),
                faltas_consecutivas: Number(params[3] || 0),
                origem: String(params[4] || 'manual'),
                enviado_por_nome: params[5] || null,
                canais: params[6] || '',
                enviado_em: new Date().toISOString()
            };
            sentAlertsLog.push(rec.aluno_id);
            sentAlertsRecords.push(rec);
            return [{ insertId: sentAlertsRecords.length }];
        }
        if (upper.includes('FROM ALUNOS') && upper.includes('WHERE ID = ?')) {
            const aid = Number(params[0]);
            const found = dbAlunos.find(a => a.id === aid);
            return [found ? [{ ...found }] : []];
        }
        if (upper.includes('FROM ALUNOS WHERE')) {
            bulkQueriesCaptured.push(sql);
            if (upper.includes("STATUS = 'INATIVO'")) {
                return [dbAlunos.filter(a => a.status === 'inativo')];
            }
            if (upper.includes("STATUS = 'ATIVO'")) {
                return [dbAlunos.filter(a => a.status === 'ativo')];
            }
            return [dbAlunos];
        }
        return [[]];
    };

    const secret = process.env.JWT_SECRET || 'test_secret';
    const adminToken = jwt.sign({ id: 1, cargo: 'admin', nome: 'Admin' }, secret, { expiresIn: '1h' });
    const profToken = jwt.sign({ id: 2, cargo: 'professor', nome: 'Prof' }, secret, { expiresIn: '1h' });
    const alunoToken = jwt.sign({ id: 10, aluno_id: 10, cargo: 'aluno', nome: 'Aluno' }, secret, { expiresIn: '1h' });

    const server = app.listen(0);
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        // RBAC GET /api/checkins/faltas-consecutivas
        assert.equal((await fetch(`${baseUrl}/api/checkins/faltas-consecutivas`)).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/checkins/faltas-consecutivas`, { headers: { Authorization: `Bearer ${alunoToken}` } })).status, 403);

        const faltasRes = await fetch(`${baseUrl}/api/checkins/faltas-consecutivas?status=ativo`, {
            headers: { Authorization: `Bearer ${profToken}` }
        });
        assert.equal(faltasRes.status, 200);
        const faltasBody = await faltasRes.json();
        assert.equal(faltasBody.success, true);
        assert.equal(faltasBody.data.length, 2);
        assert.equal(faltasBody.data[0].id, 10, 'Aluno com mais faltas deve vir sempre em primeiro');
        assert.ok(faltasBody.data[0].faltas_consecutivas >= faltasBody.data[1].faltas_consecutivas);

        // Envio direto de mensagem pela tela de Faltas em Sequência
        assert.equal((await fetch(`${baseUrl}/api/checkins/faltas-consecutivas/10/notificar`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${alunoToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ mensagem: 'Oi' })
        })).status, 403);

        const notifyRes = await fetch(`${baseUrl}/api/checkins/faltas-consecutivas/10/notificar`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                enviar_whatsapp: true,
                enviar_email: true,
                mensagem: 'Olá {nome}, sentimos sua falta ({faltas} faltas)!',
                faltas: 12,
                dias_sem_treinar: 20
            })
        });
        assert.equal(notifyRes.status, 200);
        const notifyBody = await notifyRes.json();
        assert.equal(notifyBody.data.mensagem_marcada, true);
        assert.equal(manualWaCalls.length, 1);
        assert.equal(manualEmailCalls.length, 1);
        assert.ok(manualWaCalls[0].text.includes('12 faltas'));

        // Após o envio manual, GET /api/checkins/faltas-consecutivas deve marcar o aluno #10 como mensagem_enviada = true
        const faltasAfterNotifyRes = await fetch(`${baseUrl}/api/checkins/faltas-consecutivas?status=ativo`, {
            headers: { Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(faltasAfterNotifyRes.status, 200);
        const faltasAfterNotifyBody = await faltasAfterNotifyRes.json();
        const aluno10Row = faltasAfterNotifyBody.data.find(a => a.id === 10);
        assert.equal(aluno10Row.mensagem_enviada, true);
        assert.equal(aluno10Row.ultimo_aviso_origem, 'manual');
        assert.equal(aluno10Row.ultimo_aviso_por, 'Admin');

        // Marcação de envio externo via WhatsApp Web (RBAC + gravação)
        assert.equal((await fetch(`${baseUrl}/api/checkins/faltas-consecutivas/10/marcar-enviado`, { method: 'POST' })).status, 401);
        assert.equal((await fetch(`${baseUrl}/api/checkins/faltas-consecutivas/10/marcar-enviado`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${alunoToken}`, 'Content-Type': 'application/json' },
            body: '{}'
        })).status, 403);
        const marcarWaRes = await fetch(`${baseUrl}/api/checkins/faltas-consecutivas/10/marcar-enviado`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${profToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ faltas: 12, dias_sem_treinar: 20 })
        });
        assert.equal(marcarWaRes.status, 200);
        assert.equal((await marcarWaRes.json()).data.origem, 'whatsapp_web');

        // Envio em massa filtrado por status: alunos_inativos vs alunos_ativos vs todos_alunos_geral
        const inativosRes = await fetch(`${baseUrl}/api/mensagens-config/enviar-manual`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                destino_tipo: 'alunos_inativos',
                enviar_whatsapp: true,
                enviar_email: true,
                titulo: 'Volte a treinar!',
                mensagem: 'Olá {nome}, queremos você de volta!'
            })
        });
        assert.equal(inativosRes.status, 200);
        const inativosBody = await inativosRes.json();
        assert.equal(inativosBody.data.whatsapp.total_fila, 1);
        assert.equal(bulkQueueCalls[0].recipients[0].id, 12);

        const todosGeralRes = await fetch(`${baseUrl}/api/mensagens-config/enviar-manual`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                destino_tipo: 'todos_alunos_geral',
                enviar_whatsapp: true,
                enviar_email: false,
                titulo: 'Aviso Geral',
                mensagem: 'Olá {nome}, recado geral!'
            })
        });
        assert.equal(todosGeralRes.status, 200);
        assert.equal(bulkQueueCalls[1].recipients.length, 3);

        // Se o aluno #10 já recebeu aviso manual recente, o alerta automático também respeita e não duplica
        const execSkipManualRes = await fetch(`${baseUrl}/api/mensagens-config/faltas-automaticas/executar`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: '{}'
        });
        assert.equal(execSkipManualRes.status, 200);
        assert.equal((await execSkipManualRes.json()).data.notified, 0, 'Não deve enviar automático se equipe já notificou recentemente');

        // Execução do alerta automático de faltas sem envio prévio (somente aluno #10 elegível >= 5 dias; 2ª execução respeita cooldown)
        sentAlertsLog.length = 0;
        sentAlertsRecords.length = 0;
        const exec1Res = await fetch(`${baseUrl}/api/mensagens-config/faltas-automaticas/executar`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: '{}'
        });
        assert.equal(exec1Res.status, 200);
        const exec1Body = await exec1Res.json();
        assert.equal(exec1Body.data.notified, 1);
        assert.deepEqual(exec1Body.data.ids, [10]);
        assert.equal(autoDispatched.length, 1);
        assert.equal(autoDispatched[0].eventKey, 'alerta_faltas_consecutivas');

        const exec2Res = await fetch(`${baseUrl}/api/mensagens-config/faltas-automaticas/executar`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: '{}'
        });
        assert.equal(exec2Res.status, 200);
        const exec2Body = await exec2Res.json();
        assert.equal(exec2Body.data.notified, 0, 'Cooldown deve evitar reenvio duplicado dentro do intervalo');
    } finally {
        server.close();
        pool.query = origPoolQuery;
        notificationConfigService.getConfig = origGetConfig;
        notificationConfigService.saveConfig = origSaveConfig;
        notificationConfigService.dispatchEvent = origDispatchEvent;
        whatsappService.sendTextMessage = origSendWaText;
        whatsappService.ensureWhatsAppColumn = origEnsureWaCol;
        whatsappService.status = origWaStatus;
        whatsappService.sock = origWaSock;
        emailService.sendNotificationEmail = origSendNotifEmail;
        emailService.sendBulkNotificationEmails = origSendBulkEmails;
        whatsappBulkQueueService.enqueueCampaign = origEnqueueCampaign;
    }

    // 3. Contratos e compilação frontend
    const checkinsJs = fs.readFileSync(path.join(__dirname, '../public/js/checkins.js'), 'utf8');
    const msgConfigJs = fs.readFileSync(path.join(__dirname, '../public/js/mensagens-config.js'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');

    assert.ok(indexHtml.includes('id="btn-tab-checkin-faltas"'));
    assert.ok(indexHtml.includes('id="checkin-tab-faltas"'));
    assert.ok(indexHtml.includes('id="faltas-table-body"'));
    assert.ok(indexHtml.includes('value="alunos_inativos"'));
    assert.ok(indexHtml.includes('value="alunos_ativos"'));
    assert.ok(indexHtml.includes('value="todos_alunos_geral"'));
    assert.ok(indexHtml.includes('id="faltas-envio-filter"'));
    assert.ok(indexHtml.includes('/js/checkins.js?v=2.5'));
    assert.ok(indexHtml.includes('/js/mensagens-config.js?v=1.7'));
    assert.ok(checkinsJs.includes('loadFaltasConsecutivas'));
    assert.ok(checkinsJs.includes('AlunoDetalhesModule.openDossier'));
    assert.ok(checkinsJs.includes('openModalMensagemFalta'));
    assert.ok(checkinsJs.includes('mensagem_enviada'));
    assert.ok(checkinsJs.includes('marcar-enviado'));
    assert.ok(checkinsJs.includes('msg-falta-already-sent-alert'));
    assert.ok(msgConfigJs.includes('dias_sem_treino'));
    assert.ok(msgConfigJs.includes('runAutomaticAbsenceCheck'));
    assert.ok(msgConfigJs.includes('alunos_inativos'));
    const serverSrc = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
    assert.ok(serverSrc.includes("const pool = require('./db/connection')"));
    assert.doesNotThrow(() => new Function(checkinsJs), 'checkins.js deve compilar sem erros de sintaxe');
    assert.doesNotThrow(() => new Function(msgConfigJs), 'mensagens-config.js deve compilar sem erros de sintaxe');

    // Contratos de UX da Central de Mensagens
    assert.ok(indexHtml.includes('id="btn-tab-msg-geral"'));
    assert.ok(indexHtml.includes('id="tab-msg-geral"'));
    assert.ok(indexHtml.includes('id="msg-dirty-save-bar"'));
    assert.ok(indexHtml.includes('id="msg-servicos-summary-bar"'));
    assert.ok(indexHtml.includes('id="msg-filtro-categoria-bar"'));
    assert.ok(indexHtml.includes('/css/style.css?v=7.0'));
    assert.ok(msgConfigJs.includes('expandedKeys'));
    assert.ok(msgConfigJs.includes('markDirty'));
    assert.ok(msgConfigJs.includes('updateServicesSummary'));
    assert.ok(msgConfigJs.includes('renderCategoryFilters'));
});

test('Arena 8-Bit PRO COMBATE: Lógica de Revanche, Bônus, Placar e UX', () => {
    const {
        REVENGE_WIN_BONUS_POINTS,
        classifyRevengeMatch,
        evaluateChallengeEligibility
    } = require('../services/arenaCombatService');

    assert.equal(REVENGE_WIN_BONUS_POINTS, 4);

    // 1. Placar sempre na perspectiva do jogador (Você x Adversário)
    const defesaPendente = classifyRevengeMatch({
        id: 10,
        vencedor_lado: 'oponente',
        rounds_desafiante: 0,
        rounds_oponente: 2,
        desafio_revanche_visto: 0
    }, null);
    assert.equal(defesaPendente.placar, '2 x 0');
    assert.equal(defesaPendente.voce_venceu_fantasma, true);
    assert.equal(defesaPendente.status_revanche, 'pendente_defesa');
    assert.equal(defesaPendente.pendente, true);
    assert.equal(defesaPendente.bonus_revanche, 0);

    // 2. Derrota do fantasma sem resposta -> pendente_derrota com +4 pts bônus
    const derrotaPendente = classifyRevengeMatch({
        id: 15,
        vencedor_lado: 'desafiante',
        rounds_desafiante: 2,
        rounds_oponente: 1,
        desafio_revanche_visto: 0
    }, null);
    assert.equal(derrotaPendente.placar, '1 x 2');
    assert.equal(derrotaPendente.voce_venceu_fantasma, false);
    assert.equal(derrotaPendente.status_revanche, 'pendente_derrota');
    assert.equal(derrotaPendente.pendente, true);
    assert.equal(derrotaPendente.bonus_revanche, 4);

    // 3. Revanche respondida com vitória (reply.id > incoming.id) -> vingada
    const vingada = classifyRevengeMatch(
        { id: 15, vencedor_lado: 'desafiante', rounds_desafiante: 2, rounds_oponente: 0, desafio_revanche_visto: 0 },
        { id: 19, vencedor_lado: 'desafiante', rounds_desafiante: 2, rounds_oponente: 0, created_at: '2026-12-08T20:00:00Z' }
    );
    assert.equal(vingada.status_revanche, 'vingada');
    assert.equal(vingada.pendente, false);
    assert.equal(vingada.resposta_venceu, true);
    assert.equal(vingada.resposta_placar, '2 x 0');

    // 4. Revanche respondida com derrota -> respondida_derrota
    const revPerdida = classifyRevengeMatch(
        { id: 20, vencedor_lado: 'desafiante', rounds_desafiante: 2, rounds_oponente: 1, desafio_revanche_visto: 1 },
        { id: 25, vencedor_lado: 'oponente', rounds_desafiante: 0, rounds_oponente: 2, created_at: '2026-12-08T21:00:00Z' }
    );
    assert.equal(revPerdida.status_revanche, 'respondida_derrota');
    assert.equal(revPerdida.pendente, false);
    assert.equal(revPerdida.resposta_venceu, false);
    assert.equal(revPerdida.resposta_placar, '0 x 2');

    // 5. Defesa marcada como vista sem resposta posterior -> vista
    const defesaVista = classifyRevengeMatch({
        id: 30,
        vencedor_lado: 'oponente',
        rounds_desafiante: 1,
        rounds_oponente: 2,
        desafio_revanche_visto: 1
    }, null);
    assert.equal(defesaVista.status_revanche, 'vista');
    assert.equal(defesaVista.pendente, false);
    assert.equal(defesaVista.bonus_revanche, 0);

    // 6. Elegibilidade: revanche pendente ignora apenas limite por oponente, mantendo limite diário global e check-in
    const baseCfg = {
        arena_ativo: true,
        limite_diario_lutas: 5,
        limite_lutas_por_oponente_dia: 1,
        exigir_avaliacao_rpg: false,
        permitir_desafiar_sem_avaliacao: true,
        exigir_checkin_dias: 7
    };
    const bloqueadaSemRevanche = evaluateChallengeEligibility({
        cfg: baseCfg,
        playerProfile: { avaliado_pelo_professor: true },
        opponentProfile: { avaliado_pelo_professor: true },
        oponenteTipo: 'aluno',
        lutasHojeTotal: 1,
        lutasHojeContraOponente: 1,
        hasRecentCheckin: true,
        hasPendingRevenge: false
    });
    assert.equal(bloqueadaSemRevanche.allowed, false);
    assert.equal(bloqueadaSemRevanche.code, 'limite_por_oponente_dia');

    const liberadaComRevanche = evaluateChallengeEligibility({
        cfg: baseCfg,
        playerProfile: { avaliado_pelo_professor: true },
        opponentProfile: { avaliado_pelo_professor: true },
        oponenteTipo: 'aluno',
        lutasHojeTotal: 1,
        lutasHojeContraOponente: 1,
        hasRecentCheckin: true,
        hasPendingRevenge: true
    });
    assert.equal(liberadaComRevanche.allowed, true);

    const bloqueadaLimiteGlobal = evaluateChallengeEligibility({
        cfg: baseCfg,
        playerProfile: { avaliado_pelo_professor: true },
        opponentProfile: { avaliado_pelo_professor: true },
        oponenteTipo: 'aluno',
        lutasHojeTotal: 5,
        lutasHojeContraOponente: 1,
        hasRecentCheckin: true,
        hasPendingRevenge: true
    });
    assert.equal(bloqueadaLimiteGlobal.allowed, false);
    assert.equal(bloqueadaLimiteGlobal.code, 'limite_diario');

    const bloqueadaCheckin = evaluateChallengeEligibility({
        cfg: baseCfg,
        playerProfile: { avaliado_pelo_professor: true },
        opponentProfile: { avaliado_pelo_professor: true },
        oponenteTipo: 'aluno',
        lutasHojeTotal: 1,
        lutasHojeContraOponente: 1,
        hasRecentCheckin: false,
        hasPendingRevenge: true
    });
    assert.equal(bloqueadaCheckin.allowed, false);
    assert.equal(bloqueadaCheckin.code, 'checkin_obrigatorio');

    // 7. Contratos de rotas e frontend
    const arenaRoute = fs.readFileSync(path.join(__dirname, '../routes/arena.js'), 'utf8');
    const arenaDir = path.join(__dirname, '../public/arena-muay-thai');
    const html = fs.readFileSync(path.join(arenaDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(arenaDir, 'css/arena.css'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(arenaDir, 'js/lobby.js'), 'utf8');

    assert.ok(arenaRoute.includes("'/revanches/marcar-vistas'"));
    assert.ok(arenaRoute.includes('revanche_resultado'));
    assert.ok(arenaRoute.includes('revanche_bonus'));
    assert.ok(arenaRoute.includes('hasPendingRevenge'));

    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false);
    assert.equal(html.includes('<style>'), false);
    assert.ok(html.includes('id="revanchesIntroBanner"'));
    assert.ok(html.includes('id="vsRevancheBanner"'));
    assert.ok(html.includes('id="resultRevancheBanner"'));
    assert.ok(css.includes('.revanche-card-pending'));
    assert.ok(css.includes('.vs-revanche-banner'));
    assert.ok(lobbyJs.includes('dismissRevancheNotice'));
    assert.ok(lobbyJs.includes('/revanches/marcar-vistas'));
    assert.ok(lobbyJs.includes('resultRevancheBanner'));

    // 8. Contratos da estética 8-Bit Arcade, responsividade mobile sem overflow, foto real e carrossel horizontal
    assert.ok(html.includes('Press+Start+2P') && html.includes('JetBrains+Mono'));
    assert.ok(html.includes('id="btnToggleFighterDrawer"'));
    assert.ok(html.includes('id="fighterDetailsDrawer"'));
    assert.ok(html.includes('id="arenaModesCarousel"'));
    assert.ok(html.includes('id="btnToggleRulesTooltip"'));
    assert.ok(css.includes('scroll-snap-type: x mandatory'));
    assert.ok(css.includes('grid-template-columns: 76px minmax(0, 1fr)'));
    assert.ok(css.includes('min-width: 0'));
    assert.ok(css.includes('#0b0c10') && css.includes('#e62429') && css.includes('#f5b800'));
    assert.ok(lobbyJs.includes('chibi-mini-stage'));
    assert.ok(lobbyJs.includes('renderAvatarHtml'));
    assert.ok(lobbyJs.includes('sanitizePhotoUrl'));
    assert.ok(lobbyJs.includes('formatShortAiLabel'));
    assert.ok(lobbyJs.includes('has-bonus-glow'));
    assert.equal(/\son(error|click)\s*=/i.test(html) || /\son(error|click)\s*=/i.test(lobbyJs), false);

    assert.doesNotThrow(() => new Function(lobbyJs), 'lobby.js deve compilar sem erros de sintaxe');
});

test('Arena 8-Bit PRO COMBATE: Fluxo HTTP Iniciar -> Finalizar -> Contagem Diária e Bloqueio 1 Luta/Dia por Colega', async () => {
    const {
        arenaCombatService,
        getBahiaDayRange
    } = require('../services/arenaCombatService');
    const { arenaPersistenceService } = require('../services/arenaPersistenceService');

    // 1. Range diário sem dupla subtração de timezone e queries compatíveis com índice
    const dayRange = getBahiaDayRange(new Date('2026-12-08T01:30:00-03:00'));
    assert.equal(dayRange.dateIso, '2026-12-08');
    assert.equal(dayRange.start, '2026-12-08 00:00:00');
    assert.equal(dayRange.end, '2026-12-08 23:59:59');

    const svcSrc = fs.readFileSync(path.join(__dirname, '../services/arenaCombatService.js'), 'utf8');
    assert.equal(svcSrc.includes("CONVERT_TZ(created_at, '+00:00', '-03:00')"), false, 'Não deve subtrair -03:00 duas vezes em cima da conexão GMT-3');
    assert.ok(svcSrc.includes('created_at BETWEEN ? AND ?'));

    // 2. Contratos de Preview Admin e Banner de Erro no Frontend
    const arenaDir = path.join(__dirname, '../public/arena-muay-thai');
    const html = fs.readFileSync(path.join(arenaDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(arenaDir, 'css/arena.css'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(arenaDir, 'js/lobby.js'), 'utf8');
    assert.ok(html.includes('id="staffPreviewBanner"'));
    assert.ok(html.includes('id="btnRetrySaveMatch"'));
    assert.ok(css.includes('.staff-preview-banner'));
    assert.ok(css.includes('.result-ranking-banner.is-error'));
    assert.ok(lobbyJs.includes('PREVIEW ADMIN'));
    assert.ok(lobbyJs.includes('result-ranking-banner is-error'));
    assert.ok(lobbyJs.includes('retryOnNetworkError'));
    assert.ok(lobbyJs.includes('submitMatchFinalization'));
    assert.ok(lobbyJs.includes("cache: 'no-store'"));
    assert.doesNotThrow(() => new Function(lobbyJs), 'lobby.js deve compilar sem erros de sintaxe');

    // 3. Simulação HTTP real: Iniciar -> Limpar RAM (multi-worker) -> Finalizar -> Retry Idempotente -> Segundo Iniciar bloqueado (429)
    const origPoolQuery = pool.query.bind(pool);
    const origCombatTables = arenaCombatService.tablesEnsured;
    const origPersistTables = arenaPersistenceService.tablesEnsured;
    const insertedPartidas = [];
    const matchSessionsStore = new Map();
    let usedBetweenFilterCount = 0;

    arenaCombatService.resetForTests();
    arenaCombatService.tablesEnsured = true;
    arenaPersistenceService.tablesEnsured = true;

    pool.query = async (sql, params = []) => {
        const s = String(sql || '');
        if (s.includes('INSERT INTO arena_match_sessions')) {
            matchSessionsStore.set(String(params[0]), {
                match_token: String(params[0]),
                desafiante_id: Number(params[1]),
                session_json: String(params[2]),
                consumed_at: null,
                result_json: null,
                not_expired: 1
            });
            return [{ affectedRows: 1 }];
        }
        if (s.includes('SELECT session_json, consumed_at, result_json') && s.includes('FROM arena_match_sessions')) {
            const row = matchSessionsStore.get(String(params[0]));
            if (!row || Number(row.desafiante_id) !== Number(params[1])) return [[]];
            return [[row]];
        }
        if (s.includes('UPDATE arena_match_sessions') && s.includes('result_json = ?')) {
            const row = matchSessionsStore.get(String(params[1]));
            if (row && Number(row.desafiante_id) === Number(params[2])) {
                row.consumed_at = row.consumed_at || new Date();
                row.result_json = String(params[0]);
                return [{ affectedRows: 1 }];
            }
            return [{ affectedRows: 0 }];
        }
        if (s.includes('UPDATE arena_match_sessions') && s.includes('consumed_at = NOW()')) {
            const row = matchSessionsStore.get(String(params[0]));
            if (row && Number(row.desafiante_id) === Number(params[1]) && row.consumed_at === null) {
                row.consumed_at = new Date();
                return [{ affectedRows: 1 }];
            }
            return [{ affectedRows: 0 }];
        }
        if (s.includes('FROM configuracoes_arena')) {
            return [[{
                arena_ativo: 1,
                limite_diario_lutas: 10,
                limite_lutas_por_oponente_dia: 1,
                permitir_sparring_ia: 1,
                exigir_avaliacao_rpg: 0,
                permitir_desafiar_sem_avaliacao: 1,
                exigir_checkin_dias: 0,
                periodo_ranking_dias: 30,
                boss_ativo: 1,
                boss_nome: 'Mestre Sombra',
                boss_nivel: 15
            }]];
        }
        if (s.includes('FROM alunos a') && s.includes('WHERE a.id = ?')) {
            const reqId = Number(params[0]);
            if (reqId === 401 || reqId === 402) {
                return [[{
                    id: reqId,
                    nome_completo: reqId === 401 ? 'Atleta Um' : 'Colega Dois',
                    genero: 'M',
                    avatar_tom: 'branca',
                    avatar_luva: 'padrao',
                    titulo_ativo: 'Atleta PRO',
                    foto_perfil_url: null,
                    aceitar_desafios: 1,
                    prajied_nome: 'Ponta Vermelha',
                    prajied_ordem: 2,
                    prajied_cor: '#e62429',
                    prajied_cor_sec: '#ffffff'
                }]];
            }
            return [[]];
        }
        if (s.includes('SELECT COUNT(*) AS total') && s.includes('FROM arena_partidas')) {
            if (s.includes('created_at BETWEEN ? AND ?')) usedBetweenFilterCount++;
            const desafiante = Number(params[0]);
            if (s.includes('AND oponente_id = ?')) {
                const oponente = Number(params[1]);
                const total = insertedPartidas.filter(p => p.desafiante_id === desafiante && p.oponente_id === oponente && p.oponente_tipo === 'aluno').length;
                return [[{ total }]];
            }
            const total = insertedPartidas.filter(p => p.desafiante_id === desafiante).length;
            return [[{ total }]];
        }
        if (s.includes('INSERT INTO arena_partidas')) {
            const newId = 500 + insertedPartidas.length + 1;
            insertedPartidas.push({
                id: newId,
                desafiante_id: Number(params[0]),
                oponente_id: params[1] ? Number(params[1]) : null,
                oponente_tipo: String(params[2] || 'aluno')
            });
            return [{ insertId: newId }];
        }
        if (s.includes('UPDATE arena_partidas') || s.includes('INSERT INTO arena_carreira_aluno') || s.includes('INSERT INTO arena_cinturao') || s.includes('UPDATE arena_carreira_aluno')) {
            return [{ affectedRows: 1 }];
        }
        return [[]];
    };

    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    const alunoToken = jwt.sign({ id: 401, aluno_id: 401, cargo: 'aluno' }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m' });

    try {
        // Iniciar 1ª luta contra Colega 402
        const initRes1 = await fetch(`${baseUrl}/api/aluno/arena/iniciar`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${alunoToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ oponente_tipo: 'aluno', oponente_id: 402 })
        });
        assert.equal(initRes1.status, 200);
        const initJson1 = await initRes1.json();
        assert.equal(initJson1.success, true);
        assert.ok(initJson1.data?.match_token);
        assert.equal(matchSessionsStore.has(initJson1.data.match_token), true);

        // Simular outro worker Node.js / restart limpando a RAM antes de /finalizar
        arenaCombatService.pendingMatches.clear();

        const matchPayload = {
            match_token: initJson1.data.match_token,
            rounds_vencidos: 2,
            rounds_perdidos: 0,
            duracao_segundos: 42,
            parries: 2,
            checks: 1,
            combos: 3,
            counters: 1,
            dodges: 1,
            perfect_rounds: 0,
            socos: 10,
            chutes: 5,
            joelhos: 2,
            clinch: 0,
            criticos: 1,
            especiais_usados: 1,
            dano_causado: 120
        };

        // Finalizar 1ª luta -> recupera sessão do banco, grava em arena_partidas e retorna lutas_hoje = 1
        const finRes = await fetch(`${baseUrl}/api/aluno/arena/finalizar`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${alunoToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(matchPayload)
        });
        assert.equal(finRes.status, 200, 'POST /finalizar não deve retornar HTTP 500 por ReferenceError');
        const finJson = await finRes.json();
        assert.equal(finJson.success, true);
        assert.equal(finJson.data.partida_id, 501);
        assert.ok(finJson.data.wiki_sugestao && finJson.data.wiki_sugestao.titulo);
        assert.equal(finJson.data.lutas_hoje, 1);
        assert.equal(finJson.data.pode_lutar_novamente_contra_oponente, false);
        assert.equal(insertedPartidas.length, 1);
        assert.ok(usedBetweenFilterCount >= 4);

        // Retry idempotente (simula retry do cliente após queda na resposta) -> deve retornar 200 sem duplicar partida
        arenaCombatService.recentResults.clear();
        const finRetryRes = await fetch(`${baseUrl}/api/aluno/arena/finalizar`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${alunoToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(matchPayload)
        });
        assert.equal(finRetryRes.status, 200);
        const finRetryJson = await finRetryRes.json();
        assert.equal(finRetryJson.success, true);
        assert.equal(finRetryJson.data.partida_id, 501);
        assert.equal(insertedPartidas.length, 1, 'Retry não deve inserir partida duplicada');

        // Tentar desafiar o mesmo colega 402 novamente hoje -> deve bloquear (429 limite_por_oponente_dia)
        const initRes2 = await fetch(`${baseUrl}/api/aluno/arena/iniciar`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${alunoToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ oponente_tipo: 'aluno', oponente_id: 402 })
        });
        assert.equal(initRes2.status, 429);
        const initJson2 = await initRes2.json();
        assert.equal(initJson2.success, false);
        assert.equal(initJson2.code, 'limite_por_oponente_dia');
    } finally {
        server.close();
        pool.query = origPoolQuery;
        arenaCombatService.tablesEnsured = origCombatTables;
        arenaPersistenceService.tablesEnsured = origPersistTables;
        arenaCombatService.resetForTests();
    }
});

test('Arena 8-Bit PRO COMBATE: Motor ChibiFighterRenderer 48x48, Paper-Doll, Estados e Sprite Sheets', () => {
    const arenaDir = path.join(__dirname, '../public/arena-muay-thai');
    const html = fs.readFileSync(path.join(arenaDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(arenaDir, 'css/arena.css'), 'utf8');
    const spritesJs = fs.readFileSync(path.join(arenaDir, 'js/sprites.js'), 'utf8');
    const engineJs = fs.readFileSync(path.join(arenaDir, 'js/engine.js'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(arenaDir, 'js/lobby.js'), 'utf8');
    const arenaRoute = fs.readFileSync(path.join(__dirname, '../routes/arena.js'), 'utf8');

    // 1. Contratos de Renderizador Chibi 48x48, Contorno 1px e Paper-Doll
    assert.ok(spritesJs.includes('class ChibiFighterRenderer'));
    assert.ok(spritesJs.includes('const GRID_SIZE = 48;'));
    assert.ok(spritesJs.includes('imageSmoothingEnabled = false'));
    assert.ok(spritesJs.includes('#0a0a0e'));
    assert.ok(spritesJs.includes('prajiedCorSec'));
    assert.ok(spritesJs.includes('loadSpriteSheet'));
    assert.ok(spritesJs.includes('facing'));
    for (const st of ['IDLE', 'PUNCH', 'KICK', 'SPECIAL', 'HIT', 'KO']) {
        assert.ok(spritesJs.includes(`'${st}'`), `sprites.js deve suportar estado ${st}`);
    }

    // 2. Backend expõe avatar_cabelo / cabelo para camadas Paper-Doll
    assert.ok(arenaRoute.includes('a.avatar_cabelo'));
    assert.ok(arenaRoute.includes('cabelo: alunoRow.avatar_cabelo'));

    // 3. Tela de combate e mini-palcos do lobby integrados sem smoothing e sem inline handlers
    assert.ok(engineJs.includes('imageSmoothingEnabled = false'));
    assert.ok(engineJs.includes('prajiedCorSec'));
    assert.ok(engineJs.includes('P.profile.cabelo'));
    assert.ok(lobbyJs.includes('chibi-mini-stage'));
    assert.ok(lobbyJs.includes('startLobbyChibiIdleLoop'));
    assert.ok(css.includes('.chibi-mini-stage'));
    assert.ok(css.includes('image-rendering: pixelated'));
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false);
    assert.equal(html.includes('<style>'), false);
    assert.equal(/\son(error|click)\s*=/i.test(html) || /\son(error|click)\s*=/i.test(lobbyJs), false);

    // 4. Compilação limpa dos módulos JS (e execução em Node sem DOM para ChibiFighterRenderer)
    for (const [name, src] of [['sprites.js', spritesJs], ['engine.js', engineJs], ['lobby.js', lobbyJs]]) {
        assert.doesNotThrow(() => new Function(src), `Módulo ${name} deve compilar sem erros de sintaxe`);
    }
    const sandboxWin = {};
    new Function('window', spritesJs)(sandboxWin);
    assert.equal(typeof sandboxWin.ArenaSprites?.ChibiFighterRenderer, 'function');
    const renderer = new sandboxWin.ArenaSprites.ChibiFighterRenderer();
    assert.equal(renderer.resolveState({ pose: 'idle' }), 'IDLE');
    assert.equal(renderer.resolveState({ pose: 'jab' }), 'PUNCH');
    assert.equal(renderer.resolveState({ pose: 'high_kick' }), 'KICK');
    assert.equal(renderer.resolveState({ pose: 'special' }), 'SPECIAL');
    assert.equal(renderer.resolveState({ isHurt: true }), 'HIT');
    assert.equal(renderer.resolveState({ pose: 'ko' }), 'KO');
});

test('Arena 8-Bit PRO COMBATE: Tela Pós-Luta Responsiva no Mobile (Retrato e Paisagem)', () => {
    const arenaDir = path.join(__dirname, '../public/arena-muay-thai');
    const html = fs.readFileSync(path.join(arenaDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(arenaDir, 'css/arena.css'), 'utf8');
    const engineJs = fs.readFileSync(path.join(arenaDir, 'js/engine.js'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(arenaDir, 'js/lobby.js'), 'utf8');

    assert.ok(html.includes('id="screen-result"'));
    assert.ok(html.includes('class="result-actions"'));
    assert.ok(html.includes('class="result-ranking-banner result-boss-banner"'));
    assert.ok(html.includes('id="btnResultOpenGuia"'));
    assert.ok(html.includes('id="btnRetrySaveMatch"'));
    assert.ok(html.includes('id="btnResultLobby"'));
    assert.ok(html.includes('id="btnResultRematch"'));
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false);
    assert.equal(html.includes('<style>'), false);

    assert.ok(css.includes('#screen-result .btn-8bit'));
    assert.ok(css.includes('white-space: normal'));
    assert.ok(css.includes('overflow-wrap: anywhere'));
    assert.ok(css.includes('repeat(2, minmax(0, 1fr))'));
    assert.ok(css.includes('.result-ranking-banner.is-error'));
    assert.ok(css.includes('@media (max-width: 640px)'));
    assert.ok(css.includes('orientation: landscape'));

    assert.ok(lobbyJs.includes('window.scrollTo(0, 0)'));
    assert.ok(engineJs.includes('ctx.fillText(bannerText, viewW / 2, by + 46, bw - 24)'));
    assert.ok(engineJs.includes('ctx.fillText(subBannerText, viewW / 2, by + 76, bw - 24)'));
});

test('Arena 8-Bit PRO COMBATE: Bônus de Atributos por Rank RPG (+5/tier), Graduação (+5/nível) e Combos Especiais por Graduação', () => {
    const {
        GRADUATION_SPECIAL_COMBOS,
        getRpgRankAttributeBonus,
        getGraduationAttributeBonus,
        resolveGraduationSpecialCombos,
        mapRpgToFighterStats,
        computeFighterPower
    } = require('../services/arenaCombatService');

    // 1. Bônus por Rank RPG (+5 por tier acima de C)
    assert.equal(getRpgRankAttributeBonus('D'), 0);
    assert.equal(getRpgRankAttributeBonus('C'), 0);
    assert.equal(getRpgRankAttributeBonus('B'), 5);
    assert.equal(getRpgRankAttributeBonus('A'), 10);
    assert.equal(getRpgRankAttributeBonus('S'), 15);

    // 2. Bônus por Graduação (+5 por nível acima da inicial) e 1 Combo Especial extra por graduação
    assert.equal(getGraduationAttributeBonus(1), 0);
    assert.equal(getGraduationAttributeBonus(2), 5);
    assert.equal(getGraduationAttributeBonus(4), 15);
    assert.equal(getGraduationAttributeBonus(11), 50);

    assert.equal(resolveGraduationSpecialCombos(1).length, 0);
    assert.equal(resolveGraduationSpecialCombos(2).length, 1);
    assert.equal(resolveGraduationSpecialCombos(4).length, 3);
    assert.equal(resolveGraduationSpecialCombos(11).length, GRADUATION_SPECIAL_COMBOS.length);

    // 3. Empilhamento Rank A (+10) + Graduação 4 (+15) = +25 em cada atributo + 3 combos especiais extras (4 especiais totais)
    const basePillars = { forca: 16, agilidade: 16, destreza: 16, vitalidade: 16, inteligencia: 16 }; // total 80 => Rank A
    const stacked = mapRpgToFighterStats({ is_rpg: true, pilares: basePillars, rank_combate: 'A' }, { graduacaoOrdem: 4 });
    assert.equal(stacked.atributo_bonus_rank, 10);
    assert.equal(stacked.atributo_bonus_graduacao, 15);
    assert.deepEqual(stacked.pilares_base, basePillars);
    assert.deepEqual(stacked.pilares, { forca: 41, agilidade: 41, destreza: 41, vitalidade: 41, inteligencia: 41 });
    assert.equal(stacked.bonus_evolucao.ranking_rpg.atributos_bonus, 10);
    assert.equal(stacked.bonus_evolucao.graduacao.atributos_bonus, 15);
    assert.equal(stacked.bonus_evolucao.graduacao.combos_extras, 3);
    assert.equal(stacked.combos_especiais_graduacao.length, 3);
    assert.equal(stacked.especiais_disponiveis.length, 4);

    // 4. Limites seguros de jogabilidade no topo máximo (Rank S + Graduação 11 => pilares base 20 + 15 + 50 = 85)
    const apex = mapRpgToFighterStats(
        { is_rpg: true, pilares: { forca: 20, agilidade: 20, destreza: 20, vitalidade: 20, inteligencia: 20 }, rank_combate: 'S' },
        { graduacaoOrdem: 11 }
    );
    assert.equal(apex.pilares.forca, 85);
    assert.equal(apex.especiais_disponiveis.length, 11);
    assert.ok(apex.combat_stats.cooldownScale >= 0.62);
    assert.ok(apex.combat_stats.moveSpeedMult <= 1.55);
    assert.ok(apex.combat_stats.critChance <= 0.45);
    assert.ok(apex.combat_stats.parryWindowMs <= 280);
    assert.ok(computeFighterPower({ ...apex, prajied_ordem: 11 }) > computeFighterPower({ ...stacked, prajied_ordem: 4 }));

    // 5. Contratos Frontend & CSP (bandeja de especiais e multi-hit na engine)
    const arenaDir = path.join(__dirname, '../public/arena-muay-thai');
    const html = fs.readFileSync(path.join(arenaDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(arenaDir, 'css/arena.css'), 'utf8');
    const engineJs = fs.readFileSync(path.join(arenaDir, 'js/engine.js'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(arenaDir, 'js/lobby.js'), 'utf8');

    assert.ok(html.includes('id="arenaSpecialTray"'));
    assert.ok(css.includes('.arena-special-tray'));
    assert.ok(css.includes('.special-combo-pill'));
    assert.ok(engineJs.includes('specialComboQueue'));
    assert.ok(engineJs.includes('startSpecialComboStep'));
    assert.ok(engineJs.includes('selectSpecial'));
    assert.ok(lobbyJs.includes('combos_especiais_graduacao'));
    assert.ok(lobbyJs.includes('ranking_rpg'));
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false);
    assert.equal(html.includes('<style>'), false);
    assert.equal(/\son(error|click)\s*=/i.test(html) || /\son(error|click)\s*=/i.test(lobbyJs), false);
});

test('Arena 8-Bit PRO COMBATE: Área de Treino na Academia (Saco de Pancadas, Golpes, Combos e Especiais)', () => {
    const arenaDir = path.join(__dirname, '../public/arena-muay-thai');
    const html = fs.readFileSync(path.join(arenaDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(arenaDir, 'css/arena.css'), 'utf8');
    const engineJs = fs.readFileSync(path.join(arenaDir, 'js/engine.js'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(arenaDir, 'js/lobby.js'), 'utf8');

    assert.ok(html.includes('id="trainingBagBanner"'));
    assert.ok(html.includes('id="btnStartBagTraining"'));
    assert.ok(html.includes('id="arenaTrainingBar"'));
    assert.ok(html.includes('id="btnTrainingFillSpecial"'));
    assert.ok(html.includes('id="btnTrainingAutoSpec"'));
    assert.ok(html.includes('id="btnTrainingMovesToggle"'));
    assert.ok(html.includes('id="arenaTrainingMovesPanel"'));
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false);
    assert.equal(html.includes('<style>'), false);
    assert.equal(/\son(error|click)\s*=/i.test(html) || /\son(error|click)\s*=/i.test(lobbyJs) || /\son(error|click)\s*=/i.test(engineJs), false);

    assert.ok(css.includes('.training-banner'));
    assert.ok(css.includes('.arena-training-bar'));
    assert.ok(css.includes('.arena-training-moves-panel'));

    assert.ok(engineJs.includes('isTrainingMode'));
    assert.ok(engineJs.includes('drawGymStage'));
    assert.ok(engineJs.includes('drawHeavyPunchingBag'));
    assert.ok(engineJs.includes('ACADEMIA PRO COMBATE'));
    assert.ok(engineJs.includes('bagState'));
    assert.ok(engineJs.includes('trainingStats'));
    assert.ok(engineJs.includes('autoFillSpecial'));

    assert.ok(lobbyJs.includes('startBagTraining'));
    assert.ok(lobbyJs.includes('btnStartBagTraining'));
    assert.ok(lobbyJs.includes('is_training: true'));

    for (const [name, src] of [['engine.js', engineJs], ['lobby.js', lobbyJs]]) {
        assert.doesNotThrow(() => new Function(src), `Módulo ${name} deve compilar sem erros de sintaxe`);
    }
});

test('Arena 8-Bit PRO COMBATE: Upgrade Visual Pixel Art (Ringue 2.5D, Plateia Variada, Chibi Stance, Escala e UI Arcade)', () => {
    const arenaDir = path.join(__dirname, '../public/arena-muay-thai');
    const html = fs.readFileSync(path.join(arenaDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(arenaDir, 'css/arena.css'), 'utf8');
    const spritesJs = fs.readFileSync(path.join(arenaDir, 'js/sprites.js'), 'utf8');
    const engineJs = fs.readFileSync(path.join(arenaDir, 'js/engine.js'), 'utf8');

    // 1. HTML atualizado e limpo para CSP
    assert.ok(html.includes('/arena-muay-thai/css/arena.css?v=2.3'));
    assert.ok(html.includes('/arena-muay-thai/js/sprites.js?v=2.2'));
    assert.ok(html.includes('/arena-muay-thai/js/engine.js?v=1.8'));
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false);
    assert.equal(html.includes('<style>'), false);

    // 2. Sprites Chibi: sombra ancorada por groundOffset, guarda em 2 planos e rim light no cabelo
    assert.ok(spritesJs.includes('groundOffset'));
    assert.ok(spritesJs.includes('floorDrop'));
    assert.ok(spritesJs.includes('shadowShrink'));
    assert.ok(spritesJs.includes('rim light'));
    assert.ok(spritesJs.includes('Separador de profundidade'));
    assert.doesNotThrow(() => new Function(spritesJs), 'sprites.js deve compilar sem erros de sintaxe');

    const sandboxWin = {};
    new Function('window', spritesJs)(sandboxWin);
    const renderer = new sandboxWin.ArenaSprites.ChibiFighterRenderer();
    assert.equal(renderer.resolveState({ pose: 'idle' }), 'IDLE');
    assert.equal(renderer.resolveState({ pose: 'cross' }), 'PUNCH');
    assert.equal(renderer.resolveState({ pose: 'teep' }), 'KICK');
    assert.equal(renderer.resolveState({ pose: 'special' }), 'SPECIAL');

    // 3. Cenário 2.5D Pixel Art, Escala Arcade 4.35, Contraste P1/P2 e Placar
    assert.ok(engineJs.includes('drawPixelBandedBackdrop'));
    assert.ok(engineJs.includes('drawPixelSpotlight'));
    assert.ok(engineJs.includes('drawArenaStadiumStage'));
    assert.ok(engineJs.includes('resolveOpponentCornerPalette'));
    assert.ok(engineJs.includes('scale: 4.35'));
    assert.ok(engineJs.includes('groundOffset: Math.max(0, WORLD_FLOOR_Y - P.y)'));
    assert.ok(engineJs.includes('ropeBounce'));
    assert.doesNotThrow(() => new Function(engineJs), 'engine.js deve compilar sem erros de sintaxe');

    // 4. UI de Combate Arcade: barra de especiais legível e botões sem gradiente suave moderno
    assert.match(css, /\.special-combo-pill\s*\{[^}]*font-family:\s*'VT323',\s*monospace;[^}]*font-size:\s*17px;/);
    assert.match(css, /\.arena-special-tray\s*\{[^}]*bottom:\s*42px;/);
    assert.match(css, /\.controls-hint\s*\{[^}]*font-family:\s*'VT323',\s*monospace;[^}]*font-size:\s*15px;/);
});

test('Arena 8-Bit PRO COMBATE: Refatoração Atlética 16-Bit (Proporções 64x64, Sel-Out, Rim Light, Mestre Sombra e Muay Thai)', () => {
    const arenaDir = path.join(__dirname, '../public/arena-muay-thai');
    const html = fs.readFileSync(path.join(arenaDir, 'index.html'), 'utf8');
    const spritesJs = fs.readFileSync(path.join(arenaDir, 'js/sprites.js'), 'utf8');
    const engineJs = fs.readFileSync(path.join(arenaDir, 'js/engine.js'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(arenaDir, 'js/lobby.js'), 'utf8');

    // 1. HTML atualizado com novas versões e CSP limpo
    assert.ok(html.includes('/arena-muay-thai/js/sprites.js?v=2.2'));
    assert.ok(html.includes('/arena-muay-thai/js/engine.js?v=1.8'));
    assert.ok(html.includes('/arena-muay-thai/js/lobby.js?v=2.6'));
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false);
    assert.equal(html.includes('<style>'), false);

    // 2. Sprites 16-bit 64x64: 4 tonalidades, sel-out colorido, rim light, identidade Mestre Sombra e golpes Muay Thai
    assert.ok(spritesJs.includes('const GRID_SIZE = 48;'));
    assert.ok(spritesJs.includes('const SPRITE_SIZE = 64;'));
    assert.ok(spritesJs.includes('buildFourTone'));
    assert.ok(spritesJs.includes('deepShadow'));
    assert.ok(spritesJs.includes('isShadowBoss'));
    assert.ok(spritesJs.includes('sel-out'));
    assert.ok(spritesJs.includes('rim light'));
    for (const poseTok of ["'check'", "'teep'", "'high_kick'", "'knee'", "'windup'", "'recovery'"]) {
        assert.ok(spritesJs.includes(poseTok), `sprites.js deve contemplar pose/fase ${poseTok}`);
    }

    const sandboxWin = {};
    assert.doesNotThrow(() => new Function(spritesJs), 'sprites.js deve compilar sem erros de sintaxe');
    new Function('window', spritesJs)(sandboxWin);
    const renderer = new sandboxWin.ArenaSprites.ChibiFighterRenderer();
    assert.equal(renderer.gridSize, 64);
    for (const [pose, expected] of [
        ['idle', 'IDLE'],
        ['jab', 'PUNCH'],
        ['cross', 'PUNCH'],
        ['teep', 'KICK'],
        ['high_kick', 'KICK'],
        ['special', 'SPECIAL'],
        ['ko', 'KO']
    ]) {
        assert.equal(renderer.resolveState({ pose }), expected);
    }
    assert.equal(renderer.resolveState({ isHurt: true }), 'HIT');

    // 3. Engine e Lobby integrados com identidade do Mestre Sombra
    assert.ok(engineJs.includes('isShadowMasterProfile'));
    assert.ok(engineJs.includes('isShadowBoss: isEnemyShadow'));
    assert.ok(engineJs.includes('isEnemyShadow ? 4.62 : 4.35'));
    assert.ok(lobbyJs.includes('isShadowBoss: isOpponentShadow'));
    assert.doesNotThrow(() => new Function(engineJs), 'engine.js deve compilar sem erros de sintaxe');
    assert.doesNotThrow(() => new Function(lobbyJs), 'lobby.js deve compilar sem erros de sintaxe');
});

test('Dashboard Admin UX: Grade KPI 3x2, Inadimplentes Semântico, Prajied Bicolor 2x2, Topbar Desktop e Gráfico 7 Dias', () => {
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const styleCss = fs.readFileSync(path.join(__dirname, '../public/css/style.css'), 'utf8');
    const respCss = fs.readFileSync(path.join(__dirname, '../public/css/responsive.css'), 'utf8');
    const dashJs = fs.readFileSync(path.join(__dirname, '../public/js/dashboard.js'), 'utf8');

    // 1. HTML e versões cacheadas
    assert.ok(indexHtml.includes('/css/style.css?v=7.0'));
    assert.ok(indexHtml.includes('/css/responsive.css?v=5.1'));
    assert.ok(indexHtml.includes('/js/dashboard.js?v=1.7'));
    assert.ok(indexHtml.includes('id="stat-inadimplentes-icon"'));
    assert.ok(indexHtml.includes('id="dashboard-modalidades-list" class="dashboard-dist-grid"'));

    // 2. CSS Desktop 3x2 (KPIs), 2x2 (Graduações), "..." oculto no desktop e eixo gráfico 7d
    assert.ok(styleCss.includes('#view-dashboard .stats-grid'));
    assert.ok(styleCss.includes('grid-template-columns: repeat(3, minmax(0, 1fr))'));
    assert.ok(styleCss.includes('.dashboard-dist-grid'));
    assert.ok(styleCss.includes('grid-template-columns: repeat(2, minmax(0, 1fr))'));
    assert.ok(styleCss.includes('.topbar-actions .btn.topbar-more-btn'));
    assert.ok(styleCss.includes('.freq-day-tag.is-today'));
    assert.ok(styleCss.includes('.freq-bar-track.is-today-empty'));

    // 3. CSS Mobile mantém 2x3 nos KPIs, 1 coluna nas graduações e restaura "..." no mobile
    assert.ok(respCss.includes('.topbar-actions .btn.topbar-more-btn'));
    assert.ok(respCss.includes('.dashboard-dist-grid'));
    assert.ok(respCss.includes('.freq-tag-short'));

    // 4. Compilação limpa e testes comportamentais do DashboardModule
    const sandboxWindow = {};
    const sandboxDocument = { getElementById: () => null, querySelector: () => null };
    const sandboxUI = {
        sanitizeColor: (c, fb) => (typeof c === 'string' && /^#[0-9a-f]{3,6}$/i.test(c.trim()) ? c.trim() : fb),
        escapeHtml: (s) => String(s || ''),
        formatCurrency: (v) => `R$ ${Number(v || 0).toFixed(2)}`
    };
    assert.doesNotThrow(() => {
        new Function('window', 'document', 'UI', 'API', dashJs)(sandboxWindow, sandboxDocument, sandboxUI, { get: async () => ({}) });
    }, 'dashboard.js deve compilar e inicializar sem erros');

    const DM = sandboxWindow.DashboardModule;
    assert.equal(typeof DM?.resolveGraduationPaint, 'function');

    // Prajied Amarelo (monocromático) vs Prajied Amarelo e Branco (bicolor linear-gradient)
    const solidYellow = DM.resolveGraduationPaint({
        nome: 'Prajied Amarelo',
        cor_hex_primaria: '#EAB308',
        cor_hex_secundaria: '#CA8A04'
    });
    assert.equal(solidYellow.isBicolor, false);
    assert.equal(solidYellow.swatchBg, '#EAB308');
    assert.equal(solidYellow.barBg, '#EAB308');

    const bicolorYellowWhite = DM.resolveGraduationPaint({
        nome: 'Prajied Amarelo e Branco',
        cor_hex_primaria: '#EAB308',
        cor_hex_secundaria: '#FFFFFF'
    });
    assert.equal(bicolorYellowWhite.isBicolor, true);
    assert.match(bicolorYellowWhite.swatchBg, /^linear-gradient\(/);
    assert.match(bicolorYellowWhite.barBg, /^linear-gradient\(/);
    assert.ok(bicolorYellowWhite.swatchBg.includes('#EAB308') && bicolorYellowWhite.swatchBg.includes('#FFFFFF'));

    // Contratos semânticos Inadimplentes e Rótulos do gráfico semanal
    assert.ok(dashJs.includes('#10b981') && dashJs.includes('#ef4444'));
    assert.ok(dashJs.includes('Sem check-ins'));
    assert.ok(dashJs.includes('Hoje'));
});

test('Página Alunos UX: 5 Colunas, tabular-nums, Prajied Diagonal Bicolor, Hierarquia de Status, Cards Mobile e Chips Rápidos', () => {
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const styleCss = fs.readFileSync(path.join(__dirname, '../public/css/style.css'), 'utf8');
    const respCss = fs.readFileSync(path.join(__dirname, '../public/css/responsive.css'), 'utf8');
    const compCss = fs.readFileSync(path.join(__dirname, '../public/css/components.css'), 'utf8');
    const uiJs = fs.readFileSync(path.join(__dirname, '../public/js/ui.js'), 'utf8');
    const alunosJs = fs.readFileSync(path.join(__dirname, '../public/js/alunos.js'), 'utf8');

    // 1. HTML: 5 colunas consolidadas, barra rápida + contador e contêiner mobile dedicado
    assert.ok(indexHtml.includes('<th>Graduação (Prajied)</th>'));
    assert.ok(indexHtml.includes('<th>Modalidade &amp; Frequência</th>'));
    assert.ok(indexHtml.includes('<th>Financeiro</th>'));
    assert.ok(indexHtml.includes('id="alunos-quick-chips"'));
    assert.ok(indexHtml.includes('id="alunos-results-count"'));
    assert.ok(indexHtml.includes('id="btn-limpar-filtros-alunos"'));
    assert.ok(indexHtml.includes('id="alunos-mobile-list"'));
    assert.ok(indexHtml.includes('/css/style.css?v=7.0'));
    assert.ok(indexHtml.includes('/css/components.css?v=4.4'));
    assert.ok(indexHtml.includes('/css/responsive.css?v=5.1'));
    assert.ok(indexHtml.includes('/js/ui.js?v=1.8'));
    assert.ok(indexHtml.includes('/js/alunos.js?v=6.3'));

    // 2. UI.renderBeltBadge: sólido para Prajied Amarelo vs listra diagonal para Prajied Amarelo e Branco (+ XSS-safe)
    const solidHtml = UI.renderBeltBadge('Prajied Amarelo', '#EAB308', '#CA8A04');
    assert.equal(solidHtml.includes('belt-pill-bicolor'), false);
    assert.ok(solidHtml.includes('background: #EAB308'));

    const diagonalHtml = UI.renderBeltBadge('Prajied Amarelo e Branco', '#EAB308', '#FFFFFF');
    assert.ok(diagonalHtml.includes('belt-pill-bicolor'));
    assert.ok(diagonalHtml.includes('repeating-linear-gradient(135deg, #EAB308 0px, #EAB308 5px, #FFFFFF 5px, #FFFFFF 10px)'));

    const xssBelt = UI.renderBeltBadge('<img src=x onerror=alert(1)>', 'red;url(x)', '#FFFFFF');
    assert.equal(xssBelt.includes('<img'), false);

    // 3. CSS & Compilação de alunos.js + ui.js
    assert.ok(compCss.includes('.belt-pill.belt-pill-bicolor'));
    assert.ok(styleCss.includes('.tabular-nums'));
    assert.ok(styleCss.includes('.alunos-quick-chips'));
    assert.ok(styleCss.includes('.fin-pill.is-danger'));
    assert.ok(styleCss.includes('.alunos-mobile-list'));
    assert.ok(respCss.includes('.alunos-desktop-table'));
    assert.ok(respCss.includes('.aluno-mobile-card'));
    assert.ok(respCss.includes('.aluno-mc-bottom'));

    assert.ok(alunosJs.includes('tabular-nums'));
    assert.ok(alunosJs.includes('Registrar check-in de'));
    assert.ok(alunosJs.includes('Ver ficha 360° de'));
    assert.ok(alunosJs.includes('Editar aluno'));
    assert.ok(alunosJs.includes('Mais ações para'));
    assert.ok(alunosJs.includes('syncQuickFilterChips'));
    assert.ok(alunosJs.includes('updateResultsCount'));
    assert.ok(alunosJs.includes('alunos-mobile-list'));

    assert.doesNotThrow(() => new Function(uiJs), 'ui.js deve compilar sem erros de sintaxe');
    assert.doesNotThrow(() => new Function(alunosJs), 'alunos.js deve compilar sem erros de sintaxe');
});

test('Modal 360° (Dossiê): hierarquia de ações, status de matrícula, Prajied bicolor, abas roláveis e seções colapsáveis', () => {
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const uiJs = fs.readFileSync(path.join(__dirname, '../public/js/ui.js'), 'utf8');
    const detalhesJs = fs.readFileSync(path.join(__dirname, '../public/js/aluno-detalhes.js'), 'utf8');
    const componentsCss = fs.readFileSync(path.join(__dirname, '../public/css/components.css'), 'utf8');
    const responsiveCss = fs.readFileSync(path.join(__dirname, '../public/css/responsive.css'), 'utf8');

    // 1. UI.renderStatusBadge deve mapear corretamente status no feminino e masculino
    assert.equal(UI.renderStatusBadge('ativa'), '<span class="badge-status ativo">Ativa</span>');
    assert.equal(UI.renderStatusBadge('trancada'), '<span class="badge-status trancado">Trancada</span>');
    assert.equal(UI.renderStatusBadge('cancelada'), '<span class="badge-status inativo">Cancelada</span>');
    assert.equal(UI.renderStatusBadge('ativo'), '<span class="badge-status ativo">Ativo</span>');
    const xssStatus = UI.renderStatusBadge('<script>alert(1)</script>');
    assert.equal(xssStatus.includes('<script>'), false);

    // 2. HTML do Modal 360: botões discretos de rolagem lateral nas abas + versões atualizadas
    assert.ok(indexHtml.includes('id="dossier-tabs-wrap"'));
    assert.ok(indexHtml.includes('id="dossie-tabs-scroll-left"'));
    assert.ok(indexHtml.includes('id="dossie-tabs-scroll-right"'));
    assert.ok(indexHtml.includes('/css/components.css?v=4.4'));
    assert.ok(indexHtml.includes('/css/responsive.css?v=5.1'));
    assert.ok(indexHtml.includes('/js/ui.js?v=1.8'));
    assert.ok(indexHtml.includes('/js/aluno-detalhes.js?v=3.4'));

    // 2b. Inferência bicolor confiável mesmo quando cor_hex_secundaria vem igual ou genérica no banco
    const resolvedBicolor = UI.resolveBeltColors('Prajied Amarelo e Branco', '#EAB308', '#CA8A04');
    assert.deepEqual(resolvedBicolor, { isBicolor: true, pColor: '#EAB308', sColor: '#FFFFFF' });

    // 3. JS do Dossiê: ações primárias separadas do rodapé de conta, status explícito no financeiro, Prajied bicolor, agrupamento tabular-nums, scroll de abas e collapsibles
    assert.ok(detalhesJs.includes('dossier-meta-badges'));
    assert.ok(detalhesJs.includes('dossier-meta-details tabular-nums'));
    assert.ok(detalhesJs.includes('linear-gradient(135deg,'));
    assert.ok(detalhesJs.includes('dossier-account-footer'));
    assert.ok(detalhesJs.includes('dossier-danger-confirm'));
    assert.ok(detalhesJs.includes('confirmDeleteAluno'));
    assert.ok(detalhesJs.includes('dossier-contract-status-note'));
    assert.ok(detalhesJs.includes('UI.resolveBeltColors'));
    assert.ok(detalhesJs.includes('is-bicolor'));
    assert.ok(detalhesJs.includes('updateTabsScrollState'));
    assert.ok(detalhesJs.includes('can-scroll-left'));
    assert.ok(detalhesJs.includes('can-scroll-right'));
    assert.ok(detalhesJs.includes('dossier-collapsible'));
    assert.ok(detalhesJs.includes('dossie-cal-month-select'));
    assert.ok(detalhesJs.includes('setPresencasCalendarMonth'));

    // 4. CSS desktop e responsivo
    assert.ok(componentsCss.includes('.dossier-tabs-wrap.can-scroll-left'));
    assert.ok(componentsCss.includes('.dossier-tabs-wrap.can-scroll-right'));
    assert.ok(componentsCss.includes('.dossier-meta-grad-dot.is-bicolor'));
    assert.ok(componentsCss.includes('.dossier-meta-details'));
    assert.ok(componentsCss.includes('.dossier-account-footer'));
    assert.ok(componentsCss.includes('.dossier-collapsible'));
    assert.ok(componentsCss.includes('.dossier-contract-status-note'));
    assert.match(componentsCss, /\.modal-box-dossier\s+\.modal-header\s*\{[^}]*align-items:\s*flex-start;/);
    assert.match(componentsCss, /\.modal-box-dossier\s+\.modal-header\s*\{[^}]*gap:\s*18px;/);
    assert.match(componentsCss, /\.dossier-header-main\s*\{[^}]*overflow:\s*hidden;/);
    assert.match(componentsCss, /\.dossier-header-info\s*\{[^}]*padding-right:\s*6px;/);
    const avatarCssMatch = componentsCss.match(/\.dossier-avatar\s*\{[^}]*\}/);
    assert.ok(avatarCssMatch, 'Regra .dossier-avatar deve existir');
    assert.equal(avatarCssMatch[0].includes('var(--primary-light)'), false, 'Avatar não deve usar borda azul sem legenda');
    assert.match(componentsCss, /\.dossier-meta-grad\s*\{[^}]*white-space:\s*normal;[^}]*max-width:\s*100%;/);
    const mobileDangerMatch = responsiveCss.match(/\.dossier-action-danger\s*\{[^}]*\}/);
    assert.ok(mobileDangerMatch, 'Regra mobile .dossier-action-danger deve existir');
    assert.equal(mobileDangerMatch[0].includes('grid-column'), false, 'Botão excluir não deve virar barra larga no mobile');

    assert.doesNotThrow(() => new Function(uiJs), 'ui.js deve compilar sem erros de sintaxe');
    assert.doesNotThrow(() => new Function(detalhesJs), 'aluno-detalhes.js deve compilar sem erros de sintaxe');
});

test.after(async () => {
    try {
        await pool.end();
    } catch {
        // ignore
    }
});

