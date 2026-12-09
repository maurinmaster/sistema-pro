process.env.TZ = process.env.TZ || 'America/Bahia';
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const pool = require('./db/connection');
const { resolveOrRestoreUpload } = require('./services/uploadStorage');
const { guiaInterativoConfigService } = require('./services/guiaInterativoConfigService');
const { arenaCombatService } = require('./services/arenaCombatService');

const app = express();
const PORT = process.env.PORT || 3000;

// Oculta assinatura da tecnologia do servidor
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Cabeçalhos de Segurança HTTP (equivalente ao Helmet)
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-XSS-Protection', '0');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://ui-avatars.com https://images.unsplash.com; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    );
    const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https' || process.env.NODE_ENV === 'production';
    if (isHttps) {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
});

// Configuração de CORS (permite localhost, origens configuradas e rede local privada apenas fora de produção)
const allowedOrigins = Array.from(new Set([
    ...(process.env.CORS_ORIGIN || `http://localhost:${PORT},http://127.0.0.1:${PORT}`)
        .split(',')
        .map(o => o.trim())
        .filter(Boolean),
    'https://gestor.procombate.com',
    'https://www.gestor.procombate.com'
]));

const isLocalOrPrivateNetwork = (origin) => {
    if (!origin) return true;
    if (process.env.NODE_ENV === 'production') return false;
    try {
        const url = new URL(origin);
        const host = url.hostname;
        return (
            host === 'localhost' ||
            host === '127.0.0.1' ||
            host.startsWith('192.168.') ||
            host.startsWith('10.') ||
            /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
        );
    } catch {
        return false;
    }
};

app.use(cors({
    origin: (origin, callback) => {
        // Permite requisições same-origin / sem cabeçalho Origin ou na lista permitida / rede local
        if (!origin || allowedOrigins.includes(origin) || isLocalOrPrivateNetwork(origin)) {
            return callback(null, true);
        }
        return callback(new Error('Origem não permitida pela política de CORS.'));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization']
}));

// Limite de payload contra ataques de negação de serviço (DoS)
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));

// Cache-Control no-cache para scripts, estilos, manifest, service worker, favicon e ícones PWA (evita cache antigo no CDN/navegador)
app.use(['/manifest.json', '/sw.js', '/favicon.ico', '/assets/icons', '/js', '/css'], (req, res, next) => {
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    next();
});

app.get('/favicon.ico', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.sendFile(path.join(__dirname, 'public', 'assets', 'icons', 'icon-192.png'));
});

// Serve uploads dinâmicos (wiki/alunos/conquistas) com restauração automática de diretório compartilhado / MySQL
app.get('/uploads/:folder/:filename', async (req, res, next) => {
    const folder = String(req.params.folder || '').toLowerCase();
    if (folder !== 'wiki' && folder !== 'alunos' && folder !== 'conquistas') {
        return next();
    }

    const safeFilename = path.basename(String(req.params.filename || ''));
    const urlPath = `/uploads/${folder}/${safeFilename}`;

    try {
        const resolved = await resolveOrRestoreUpload(urlPath);
        if (!resolved) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            return res.status(404).type('text/plain').send('Arquivo não encontrado.');
        }

        res.setHeader('Content-Type', resolved.mimeType || 'application/octet-stream');
        res.setHeader('Cache-Control', 'public, max-age=86400');

        if (resolved.buffer) {
            return res.send(resolved.buffer);
        }
        return res.sendFile(resolved.filePath, { cacheControl: false }, (sendErr) => {
            if (sendErr && !res.headersSent) {
                res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
                res.status(404).type('text/plain').send('Arquivo não encontrado.');
            }
        });
    } catch (err) {
        console.error('Erro ao servir arquivo de upload:', err);
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        return res.status(500).type('text/plain').send('Erro ao carregar arquivo.');
    }
});

// Guia Interativo 8-Bit de Muay Thai (controlado pelo Admin e liberado para iframe SAMEORIGIN exclusivamente aqui)
app.get(['/guia-interativo-muay-thai', '/guia-interativo-muay-thai/', '/guia-interativo-muay-thai/index.html'], async (req, res) => {
    try {
        const cfg = await guiaInterativoConfigService.getConfig();
        if (!cfg.guia_ativo) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            return res.status(403).type('text/html').send(
                '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Guia Indisponível</title></head>' +
                '<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#090d16;color:#f8fafc;font-family:sans-serif;text-align:center;padding:24px;">' +
                '<div><h2 style="margin:0 0 8px;">Guia Interativo Desativado</h2>' +
                '<p style="color:#94a3b8;margin:0;">Este guia está temporariamente desabilitado pela administração da academia.</p></div></body></html>'
            );
        }

        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        res.setHeader(
            'Content-Security-Policy',
            "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://ui-avatars.com https://images.unsplash.com; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'"
        );
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        return res.sendFile(path.join(__dirname, 'public', 'guia-interativo-muay-thai', 'index.html'));
    } catch (err) {
        console.error('Erro ao servir Guia Interativo Muay Thai:', err);
        return res.status(500).type('text/plain').send('Erro interno ao carregar Guia Interativo.');
    }
});

// Arena 8-Bit PRO COMBATE e Guia Oficial da Arena (controlados pelo Admin e liberados para iframe SAMEORIGIN aqui)
app.get(['/arena-muay-thai', '/arena-muay-thai/', '/arena-muay-thai/index.html', '/arena-muay-thai/guia', '/arena-muay-thai/guia.html'], async (req, res) => {
    try {
        const cfg = await arenaCombatService.getConfig();
        if (!cfg.arena_ativo) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            return res.status(403).type('text/html').send(
                '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Arena Indisponível</title></head>' +
                '<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#090d16;color:#f8fafc;font-family:sans-serif;text-align:center;padding:24px;">' +
                '<div><h2 style="margin:0 0 8px;">Arena 8-Bit Desativada</h2>' +
                '<p style="color:#94a3b8;margin:0;">A Arena de Combate está temporariamente desabilitada pela administração.</p></div></body></html>'
            );
        }

        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        res.setHeader(
            'Content-Security-Policy',
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://ui-avatars.com https://images.unsplash.com; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'"
        );
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        const targetFile = String(req.path || '').toLowerCase().includes('guia') ? 'guia.html' : 'index.html';
        return res.sendFile(path.join(__dirname, 'public', 'arena-muay-thai', targetFile));
    } catch (err) {
        console.error('Erro ao servir Arena 8-Bit:', err);
        return res.status(500).type('text/plain').send('Erro interno ao carregar Arena.');
    }
});

// Arquivos estáticos do frontend Vanilla
app.use(express.static(path.join(__dirname, 'public'), { index: false }));

// Rotas da API
const authRoutes = require('./routes/auth');
const alunosRoutes = require('./routes/alunos');
const modalidadesRoutes = require('./routes/modalidades');
const planosRoutes = require('./routes/planos');
const matriculasRoutes = require('./routes/matriculas');
const checkinsRoutes = require('./routes/checkins');
const faturasRoutes = require('./routes/faturas');
const dashboardRoutes = require('./routes/dashboard');

app.use('/api/auth', authRoutes);
app.use('/api/alunos', alunosRoutes);
app.use('/api/modalidades', modalidadesRoutes);
app.use('/api/planos', planosRoutes);
app.use('/api/matriculas', matriculasRoutes);
app.use('/api/checkins', checkinsRoutes);
app.use('/api/faturas', faturasRoutes);
app.use('/api/dashboard', dashboardRoutes);
const painelAlunoRoutes = require('./routes/painelAluno');
app.use('/api/aluno', painelAlunoRoutes);
const wikiGolpesRoutes = require('./routes/wikiGolpes');
app.use('/api/wiki-golpes', wikiGolpesRoutes);
const examesGraduacaoRoutes = require('./routes/examesGraduacao');
app.use('/api/exames', examesGraduacaoRoutes);
app.use('/api/aluno', examesGraduacaoRoutes);
const whatsappRoutes = require('./routes/whatsapp');
app.use('/api/whatsapp', whatsappRoutes);
const mensagensConfigRoutes = require('./routes/mensagensConfig');
app.use('/api/mensagens-config', mensagensConfigRoutes);
const missoesRoutes = require('./routes/missoes');
app.use('/api/missoes', missoesRoutes.adminRouter);
app.use('/api/aluno/missoes', missoesRoutes.alunoRouter);
const equipeRoutes = require('./routes/equipe');
app.use('/api/equipe', equipeRoutes);
const rpgFormulariosRoutes = require('./routes/rpgFormularios');
app.use('/api/rpg-formularios', rpgFormulariosRoutes);
const arenaRoutes = require('./routes/arena');
app.use('/api/arena', arenaRoutes.adminRouter);
app.use('/api/aluno/arena', arenaRoutes.alunoRouter);

// Webhook unificado Asaas (processa pagamentos de Faturas e Exames em uma única URL)
app.post('/api/webhook/asaas', async (req, res) => {
    try {
        const asaasService = require('./services/asaasService');
        const paymentReconciliationService = require('./services/paymentReconciliationService');

        if (!asaasService.isValidWebhookToken(req.headers['asaas-access-token'])) {
            return res.status(401).json({ success: false, error: 'Token de webhook inválido.' });
        }

        const { event, payment } = req.body || {};
        console.log(`[Webhook Asaas Unificado] Evento recebido: ${event} para cobrança ${payment?.id}`);

        const result = await paymentReconciliationService.processAsaasWebhookEvent({
            event,
            payment,
            origemRota: '/api/webhook/asaas'
        });

        res.status(200).json({ received: true, ...result });
    } catch (err) {
        console.error('[Webhook Asaas Unificado] Erro:', err.message);
        res.status(500).json({ error: 'Erro interno ao processar webhook' });
    }
});

// Healthcheck
app.get('/api/health', (req, res) => {
    res.json({
        status: 'online',
        service: 'Sistema de Gestão de Alunos - Artes Marciais PRO',
        timestamp: new Date().toISOString()
    });
});

// Rota principal e rotas amigáveis de Autenticação (Login na raiz /, Cadastro, Reset de Senha)
app.get(['/', '/login', '/cadastro', '/esqueci-senha', '/reset-senha'], (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.sendFile(path.join(__dirname, 'public', 'cadastro.html'));
});

// Rota do Painel Administrativo (Gestão)
app.get(['/admin', '/dashboard', '/gestao'], (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Rota amigável para o Painel do Aluno
app.get(['/painel', '/painel-aluno'], (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.sendFile(path.join(__dirname, 'public', 'painel-aluno.html'));
});

// Rota amigável para a Wiki de Técnicas e Golpes do Aluno (Página Separada)
app.get(['/painel/wiki', '/wiki-aluno'], (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.sendFile(path.join(__dirname, 'public', 'wiki-aluno.html'));
});

// Fallback para SPA (compatível com Express 5)
app.use((req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'cadastro.html'));
});

// Tratador global de erros (evita vazamento de stack traces)
app.use((err, req, res, next) => {
    if (err.message === 'Origem não permitida pela política de CORS.') {
        return res.status(403).json({ success: false, error: err.message });
    }
    if (err.type === 'entity.too.large') {
        return res.status(413).json({ success: false, error: 'Payload da requisição excede o tamanho máximo permitido.' });
    }
    console.error('Erro não tratado na aplicação:', err);
    res.status(500).json({ success: false, error: 'Erro interno no servidor.' });
});

// Inicialização em segundo plano (compatível com runner Passenger/LiteSpeed da Hostinger e execução direta)
if (process.env.NODE_ENV !== 'test') {
    const bootstrapTimer = setTimeout(() => {
        try {
            const whatsappService = require('./services/whatsappService');
            whatsappService.ensureWhatsAppColumn().catch(() => {});
            whatsappService.initAutoReconnect();

            const notificationConfigService = require('./services/notificationConfigService');
            notificationConfigService.ensureTable().catch(() => {});

            const messageLogService = require('./services/messageLogService');
            messageLogService.ensureTable().catch(() => {});

            guiaInterativoConfigService.ensureTables().catch(() => {});
            arenaCombatService.ensureTables().catch(() => {});

            const absenceTrackingService = require('./services/absenceTrackingService');
            absenceTrackingService.startAbsenceAlertScheduler(pool);
        } catch (err) {
            console.error('[Bootstrap] Erro na inicialização em segundo plano:', err.message);
        }
    }, 1500);
    if (typeof bootstrapTimer.unref === 'function') {
        bootstrapTimer.unref();
    }
}

// Inicialização do servidor (apenas quando executado diretamente, facilitando testes de integração)
if (require.main === module) {
    const http = require('http');
    const https = require('https');
    const fs = require('fs');

    // 1. Servidor HTTP padrão (Porta 3000)
    const serverHttp = http.createServer(app);
    serverHttp.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.error(`⚠️ [Porta Ocupada] A porta ${PORT} já está em uso por outro processo.`);
        } else {
            console.error('❌ Erro no servidor HTTP:', err.message);
        }
    });

    serverHttp.listen(PORT, '0.0.0.0', () => {
        console.log(`====================================================`);
        console.log(`🚀 Sistema de Gestão de Alunos em execução!`);
        console.log(`📍 Local HTTP:       http://localhost:${PORT}`);
        console.log(`📱 Rede Local HTTP:  http://192.168.3.7:${PORT}`);
        console.log(`📋 Auto-Cadastro:    http://192.168.3.7:${PORT}/cadastro`);

        const whatsappService = require('./services/whatsappService');
        whatsappService.ensureWhatsAppColumn().catch(() => {});
        whatsappService.initAutoReconnect();

        const notificationConfigService = require('./services/notificationConfigService');
        notificationConfigService.ensureTable().catch(() => {});

        const messageLogService = require('./services/messageLogService');
        messageLogService.ensureTable().catch(() => {});

        const studentStatusService = require('./services/studentStatusService');
        studentStatusService.startAutoInactivationScheduler(pool);
    });

    // 2. Servidor HTTPS seguro para desbloquear Câmera ao Vivo no celular (Porta 3443)
    try {
        const keyPath = path.join(__dirname, 'certs', 'key.pem');
        const certPath = path.join(__dirname, 'certs', 'cert.pem');
        if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
            const httpsOptions = {
                key: fs.readFileSync(keyPath),
                cert: fs.readFileSync(certPath)
            };
            const HTTPS_PORT = process.env.HTTPS_PORT || 3443;
            const serverHttps = https.createServer(httpsOptions, app);
            serverHttps.on('error', (err) => {
                if (err.code === 'EADDRINUSE') {
                    console.error(`⚠️ [Porta Ocupada] A porta HTTPS ${HTTPS_PORT} já está em uso.`);
                } else {
                    console.error('❌ Erro no servidor HTTPS:', err.message);
                }
            });
            serverHttps.listen(HTTPS_PORT, '0.0.0.0', () => {
                console.log(`🔒 Local HTTPS:      https://localhost:${HTTPS_PORT}`);
                console.log(`📱 Celular HTTPS (Câmera ao Vivo): https://192.168.3.7:${HTTPS_PORT}/cadastro`);
                console.log(`⏰ ${new Date().toLocaleString('pt-BR')}`);
                console.log(`====================================================`);
            });
        }
    } catch (err) {
        console.warn('⚠️ Não foi possível iniciar HTTPS:', err.message);
    }
}

module.exports = app;
