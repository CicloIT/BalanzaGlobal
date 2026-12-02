import { Router } from 'express';
import { getMetricasDashboard, getEnVivo, getConectividad } from '../controllers/metricasController.js';
import { requirePermission, optionalAuth } from '../middleware/authMiddleware.js';
import { PERMISSIONS } from '../config/rolesConfig.js';

const router = Router();

// GET /api/metricas/dashboard - Métricas completas para el dashboard
router.get('/dashboard', optionalAuth, requirePermission(PERMISSIONS.DASHBOARD_VIEW), getMetricasDashboard);

// GET /api/metricas/en-vivo - Estado actual por localidad (balanzas, operaciones abiertas, últimas pesadas)
router.get('/en-vivo', optionalAuth, requirePermission(PERMISSIONS.DASHBOARD_VIEW), getEnVivo);

// GET /api/metricas/conectividad?dias=1|7|30 - Historial de conexión de las balanzas (conversor y agente)
router.get('/conectividad', optionalAuth, requirePermission(PERMISSIONS.DASHBOARD_VIEW), getConectividad);

export default router;
