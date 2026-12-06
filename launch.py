import frida
import sys
import os

# Chemin compatible exe PyInstaller et script normal
def resource_path(filename):
    base = getattr(sys, '_MEIPASS', os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base, filename)

PROCESS_NAME = "DyingLightGame.exe"

def on_message(message, data):
    if message['type'] == 'send':
        print(message['payload'])
    elif message['type'] == 'error':
        print('[ERREUR]', message['stack'])

script_file = resource_path('diag.js' if '--diag' in sys.argv else 'hook.js')
with open(script_file, 'r', encoding='utf-8') as f:
    script_code = f.read()

print(f"[*] Attachement a {PROCESS_NAME}...")
try:
    session = frida.attach(PROCESS_NAME)
except frida.ProcessNotFoundError:
    print(f"[!] Process '{PROCESS_NAME}' introuvable.")
    print("[!] Processes disponibles:")
    for p in frida.get_local_device().enumerate_processes():
        if 'dying' in p.name.lower() or 'light' in p.name.lower():
            print(f"    {p.pid:6d}  {p.name}")
    print("[!] Si rien n'apparait, lance le jeu d'abord puis relance ce script.")
    sys.exit(1)

script = session.create_script(script_code)
script.on('message', on_message)
script.load()

print("[*] Hooks actifs. Ctrl+C pour arreter.")
sys.stdin.read()
