# Pasada automática del backlog de Paper Notes (ver «Backlog y autonomía» en
# CLAUDE.md). La lanza Windows Task Scheduler («Paper Notes · trabajar
# backlog», 3:30 cada noche; la de Do va a las 3:00 y no se pisan). A mano:
#   powershell -ExecutionPolicy Bypass -File backlog\trabajar.ps1
#
# Task Scheduler y no las tareas programadas de Claude, porque esas van mal
# con Claude Code (Samuel, 22 nov 2026). Tope de gasto por pasada:
# --max-budget-usd 10 (abajo). `--max-turns` no existe en el CLI.

# 'Continue' y no 'Stop': en Windows PowerShell 5.1, lo que git o claude
# escriben por stderr llega como ErrorRecord, y con 'Stop' cortaría la pasada.
$ErrorActionPreference = 'Continue'
$repo   = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $PSScriptRoot 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir ('{0:yyyy-MM-dd_HHmm}.log' -f (Get-Date))
Set-Location $repo

# Con cambios a medias de otra sesión no se toca nada: un commit se los
# llevaría por delante o el push desplegaría algo sin terminar. Los archivos
# sin seguimiento (p. ej. ESTADO.md, que escribe otra rutina) no cuentan.
$sucio = git status --porcelain --untracked-files=no
if ($sucio) {
    "$(Get-Date -Format s) Arbol de trabajo sucio, no toco nada:`n$($sucio -join "`n")" |
        Out-File -FilePath $log -Encoding utf8
    exit 0
}

# Se trabaja siempre sobre main: es lo que despliega `git push casa main`.
$rama = git rev-parse --abbrev-ref HEAD
if ($rama -ne 'main') {
    "$(Get-Date -Format s) Estoy en la rama '$rama', no en main: no toco nada." |
        Out-File -FilePath $log -Encoding utf8
    exit 0
}

# Para que `./gradlew` funcione sin anteponer JAVA_HOME (así encaja en la
# lista de herramientas permitidas de abajo).
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'

$prompt = Get-Content -Path (Join-Path $PSScriptRoot 'PROMPT.md') -Raw -Encoding utf8

# Sin nadie delante no hay a quién pedir permiso: se permiten SOLO las
# herramientas que la pasada necesita. Lo demás se rechaza solo. No hay ssh
# a propósito: lo que pida tocar el servidor (migraciones, .env) va a
# Preguntas como propuesta.
$permitidas = @(
    'Read', 'Edit', 'Write', 'Glob', 'Grep',
    'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git add:*)',
    'Bash(git commit:*)', 'Bash(git push casa main)', 'Bash(git push github main)',
    'Bash(git checkout --:*)', 'Bash(git revert:*)', 'Bash(git show:*)', 'Bash(git rev-parse:*)',
    'Bash(node:*)', 'Bash(cd:*)', 'Bash(ls:*)', 'Bash(grep:*)', 'Bash(sed -n:*)',
    'Bash(./gradlew:*)', 'Bash(android/scripts/publicar-beta.sh)',
    'mcp__tareas__tareas_listar', 'mcp__tareas__tarea_obtener', 'mcp__tareas__tarea_actualizar',
    'mcp__tareas__tarea_completar', 'mcp__tareas__tarea_crear', 'mcp__tareas__listas_listar',
    'mcp__tareas__tareas_hoy'
) -join ','

"$(Get-Date -Format s) Empieza la pasada en $repo" | Out-File -FilePath $log -Encoding utf8
& claude -p $prompt --allowedTools $permitidas --permission-mode acceptEdits --max-budget-usd 10 2>&1 |
    Out-File -FilePath $log -Append -Encoding utf8
"$(Get-Date -Format s) Termina (codigo $LASTEXITCODE)" | Out-File -FilePath $log -Append -Encoding utf8

# Los logs de más de 30 días sobran.
Get-ChildItem $logDir -Filter *.log | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } |
    Remove-Item -Force
