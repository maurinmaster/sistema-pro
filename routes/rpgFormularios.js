const express = require('express');
const router = express.Router();
const pool = require('../db/connection');
const { authenticateToken, authorizeRoles } = require('../middlewares/auth');
const rpgFormulariosService = require('../services/rpgFormulariosService');

// GET /api/rpg-formularios - Listar questionários RPG ativos
router.get('/', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    try {
        const formularios = await rpgFormulariosService.listFormularios(pool, {
            modalidadeId: req.query.modalidade_id
        });
        res.json({ success: true, data: formularios });
    } catch (err) {
        if (err && err.statusCode) {
            return res.status(err.statusCode).json({ success: false, error: err.message });
        }
        console.error('Erro ao listar questionários RPG:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao listar questionários RPG.' });
    }
});

// GET /api/rpg-formularios/:id - Obter detalhes de um questionário RPG
router.get('/:id', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    try {
        const formId = parseInt(req.params.id, 10);
        if (isNaN(formId) || formId <= 0) {
            return res.status(400).json({ success: false, error: 'ID de questionário inválido.' });
        }

        const formulario = await rpgFormulariosService.getFormularioById(pool, formId);
        if (!formulario) {
            return res.status(404).json({ success: false, error: 'Questionário RPG não encontrado.' });
        }

        res.json({ success: true, data: formulario });
    } catch (err) {
        if (err && err.statusCode) {
            return res.status(err.statusCode).json({ success: false, error: err.message });
        }
        console.error('Erro ao buscar questionário RPG:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao buscar questionário RPG.' });
    }
});

// POST /api/rpg-formularios - Criar novo questionário RPG personalizado
router.post('/', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const userId = req.user && req.user.id ? req.user.id : null;
        const created = await rpgFormulariosService.createFormulario(pool, req.body || {}, userId);
        res.status(201).json({
            success: true,
            message: 'Questionário RPG criado com sucesso.',
            data: created
        });
    } catch (err) {
        if (err && err.statusCode) {
            return res.status(err.statusCode).json({ success: false, error: err.message });
        }
        console.error('Erro ao criar questionário RPG:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao criar questionário RPG.' });
    }
});

// PUT /api/rpg-formularios/:id - Editar questionário RPG existente
router.put('/:id', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const formId = parseInt(req.params.id, 10);
        if (isNaN(formId) || formId <= 0) {
            return res.status(400).json({ success: false, error: 'ID de questionário inválido.' });
        }

        const updated = await rpgFormulariosService.updateFormulario(pool, formId, req.body || {});
        res.json({
            success: true,
            message: 'Questionário RPG atualizado com sucesso.',
            data: updated
        });
    } catch (err) {
        if (err && err.statusCode) {
            return res.status(err.statusCode).json({ success: false, error: err.message });
        }
        console.error('Erro ao atualizar questionário RPG:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao atualizar questionário RPG.' });
    }
});

// DELETE /api/rpg-formularios/:id - Desativar questionário RPG
router.delete('/:id', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const formId = parseInt(req.params.id, 10);
        if (isNaN(formId) || formId <= 0) {
            return res.status(400).json({ success: false, error: 'ID de questionário inválido.' });
        }

        const result = await rpgFormulariosService.deactivateFormulario(pool, formId);
        res.json({
            success: true,
            message: 'Questionário RPG removido com sucesso.',
            data: result
        });
    } catch (err) {
        if (err && err.statusCode) {
            return res.status(err.statusCode).json({ success: false, error: err.message });
        }
        console.error('Erro ao remover questionário RPG:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao remover questionário RPG.' });
    }
});

module.exports = router;
