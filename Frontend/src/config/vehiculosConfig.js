// Tipos que se pueden elegir como acoplado de una pesada (debe coincidir con pesadasController)
export const TIPOS_ACOPLADO = ['ACOPLADO', 'SEMI_REMOLQUE'];

// Una tolva no lleva patente: en su lugar se guarda el nombre (TOLVA AMARILLA)
export const TIPO_TOLVA = 'TOLVA';

export const vehiculosConfig = {
  id: 'vehiculos',
  label: '🚗 Vehículos',
  singular: 'vehículo',
  plural: 'vehículos',
  endpoint: '/api/vehiculos',
  columnasKeys: ['patente', 'tipo_vehiculo', 'activo'],
  columnasLabels: ['Patente', 'Tipo', 'Activo'],
  campos: [
    { name: 'patente', label: 'Patente (o nombre de la tolva)', type: 'text', placeholder: 'AB123CD', mayusculas: true },
    { name: 'tipo_vehiculo', label: 'Tipo de Vehículo', type: 'select',options:['CHASIS','SEMI_REMOLQUE','FURGON','CAMION_TANQUE','CHASIS_ACOPLADO','JAULA_DOBLE','BATEA','ACOPLADO','TOLVA','OTRO']},
    { name: 'observaciones', label: 'Observaciones', type: 'text', placeholder: 'Notas opcionales' },
  ],
};
