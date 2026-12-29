# Reporte diario RIPOR — Fiduprevisora

Plantilla para pedir el reporte del día. Yo redacto la descripción con lo que me digas que hiciste.

## Defaults fijos

Ajusta estos valores a tu `autoreporte.env` y valídalos con `ripor_mis_asignaciones` / `ripor_tareas_del_proyecto`:

- `project_id`: 193 — 384 - PROYECTO CORE FIDUPREVISORA / CECO 0384048
- `task_id`: 3036 — Tarea Personalizada
- `medio_transporte`: `moto_particular` (obligatorio en el primer reporte del día si `estado_de_fecha` dice que aún no se reportó)
- Horas: usar `disponibles` de `estado_de_fecha` como tope real. Nunca pasar el límite.
- Solo se reporta de lunes a viernes. Sabados, domingos y festivos no se reportan.
- `OriginalEstimate` Azure: mismos `disponibles` de RIPOR (ej 8 / 8.5).
- Evidencia: siempre workitem Azure `https://dev.azure.com/Linktic/384%20-%20CORE%20FIDUPREVISORA/_workitems/edit/<ID>/`

## Prompt para copiar cada día

```
Genera reporte del día YYYY-MM-DD: hice [bullets de lo que hiciste], evidencia https://dev.azure.com/.../edit/<ID>/ (opcional, si no la das la creo)
```

Ejemplos reales:
- `Genera reporte del día 2026-10-16: hice corrección de bugs en FYC y LDC y rediseño HU resoluciones v2, evidencia .../542618/`
- `Genera reporte del día 2026-10-19: hice rediseño versionamiento 2 resoluciones, evidencia .../542619`
- `Genera reporte del día 2026-10-20: hice bugs LDC y subí cambios a QA y UAT para liquidación comisiones, evidencia .../542620/`

Si no me das evidencia, la creo en Azure con `azure-task.sh` (ver abajo).

## Lo que yo hago por cada fecha (de a 1 reporte a la vez)

1. `estado_de_fecha` → ¿se puede reportar? ¿bloqueado? ¿transporte obligatorio? ¿disponibles?
2. `mis_asignaciones` → validar que 193 cubre la fecha
3. Redacto descripción 50+ caracteres con tus bullets
4. Valido/creo Task Azure → obtengo URL `.../edit/<ID>` + `title/state`
5. `preparar_reporte` (no guarda) → te muestro resumen exacto + `title/state` Azure + aviso: una vez guardado solo se corrige/borra en ripor.co
6. Espero tu `sí, registrar YYYY-MM-DD`
7. `registrar_reporte` con esos mismos datos

## Azure — crear / validar Task del día

Config en `autoreporte.env` dentro de esta misma carpeta (no se versiona, ver `autoreporte.env.example` — ojo con las comillas por el espacio en el nombre del proyecto):
```
AZURE_DEVOPS_PAT=tu_pat_aqui
AZURE_ORG=Linktic
AZURE_PROJECT="384 - CORE FIDUPREVISORA"
AZURE_ASSIGNEE="tu.correo@linktic.com"
```

Crear tarea del día (título tipo `Octubre 1 2026`, tipo `Task`, estado `2. En Curso`, suelta, `Activity=4. Desarrollo`, `SubActividad=N/A`, `Description=Reporte diario <Titulo> - Fiduprevisora`, asignada a ti):
```bash
./azure-task.sh crear 2026-10-20 8.5
# 2do arg = OriginalEstimate = disponibles de estado_de_fecha. Si se omite, 8.
# devuelve ID + URL .../edit/<ID> para usar como evidencia
```

Asignar una existente (ej la 542762 quedó sin asignar antes del fix):
```bash
./azure-task.sh asignar 542762
```

Validar una evidencia existente:
```bash
./azure-task.sh validar 542618
# trae title/state/assignedTo
```

Si `En Curso` no es transición válida desde el estado inicial, el script crea y luego intenta actualizar; si falla te muestra el estado real que devolvió Azure.
