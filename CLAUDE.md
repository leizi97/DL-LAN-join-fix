# Dying Light LAN over Radmin VPN — Analyse complète

## Contexte

Deux joueurs tentent de jouer à Dying Light en LAN via Radmin VPN. La connexion fonctionnait avec une ancienne version du jeu mais échoue avec la nouvelle version.

---

## 1. Observation initiale (Wireshark)

### Ancienne version — fonctionne

```
26.180.167.31 → 26.98.0.22    UDP  20101 → 20101  Len=178-1012
26.98.0.22    → 26.180.167.31  UDP  20101 → 20101  Len=178-1012
```

Trafic bidirectionnel propre, gros paquets de données de jeu.

### Nouvelle version — échoue

```
Phase 1 : Discovery
26.180.167.31   → 255.255.255.255  UDP  20111 → 20111  (broadcast)
26.244.122.184  → 26.180.167.31    UDP  20111 → 20111  (réponse)

Phase 2 : Connexion (échoue)
26.180.167.31   → 26.244.122.184   UDP  20101 → 0      ← port invalide
26.244.122.184  → 26.180.167.31    ICMP Destination unreachable (Port unreachable)
```

Le client envoie ses paquets de connexion vers le **port 0** — invalide, aucune socket n'écoute sur ce port.

---

## 2. Analyse du protocole

### Nouvelle architecture de ports

La nouvelle version a introduit un port de discovery séparé :

- **Port 20111** : lobby/discovery (nouveau)
- **Port 20101** : jeu (inchangé)

### Est-ce que le port est encodé dans les paquets 20111 ?

Analyse hex des paquets 20111 (réponse du serveur) :

- Contiennent : magic `WD6C`, session ID ASCII (`000002a86ec66c437291f0dcb4d410edbb`), nom du joueur, données TLV
- **Ne contiennent pas** `4E 85` (port 20101 en big-endian) — le port n'est pas transmis dans la discovery

Analyse hex du broadcast client (→ 255.255.255.255) :

- Structure TLV courte, pas de session ID, pas de port

**Conclusion** : la discovery 20111 n'échange pas le port de connexion. Le jeu est censé le connaître statiquement (20101), mais un bug dans la nouvelle version fait qu'il utilise 0 à la place — probablement une variable non initialisée.

### Confirmation via sockets

```powershell
Get-NetUDPEndpoint | Where-Object {$_.LocalPort -eq 20101}
```

- Client (`26.180.167.31`) : socket ouverte sur `26.180.167.31:20101` ✓
- Serveur (`26.244.122.184`) : socket ouverte sur `26.244.122.184:20101` ✓

Les deux ont leurs sockets ouvertes sur le bon port. Le problème est uniquement que le client adresse ses paquets vers port 0 au lieu de 20101.

---

## 3. Solutions tentées et pourquoi elles ont échoué

### Tentative 1 — WinDivert (pydivert)

WinDivert se branche sur **Windows Filtering Platform (WFP)**, qui opère dans la pile réseau Windows au-dessus du niveau NDIS.

Radmin VPN utilise un driver **TAP (layer 2 / NDIS)** — il émule une carte Ethernet complète et fonctionne en dessous du niveau où WFP opère.

**Résultat** : WinDivert ne voit aucun paquet Radmin. Le script ne loggait rien alors que Wireshark (qui utilise Npcap, capturant au niveau NDIS) voyait tout le trafic.

```
Architecture Radmin :
Jeu → socket → WFP (WinDivert ici, trop haut) → NDIS → TAP driver Radmin → réseau
                                                   ↑
                                          Wireshark/Npcap ici
```

### Tentative 2 — Scapy + Npcap

Scapy utilise Npcap comme Wireshark — il **voit** les paquets Radmin. Mais Scapy ne peut qu'**injecter** de nouveaux paquets, pas intercepter/bloquer les originaux.

**Résultat** : le jeu envoie le paquet original vers port 0 ET Scapy injecte une copie vers port 20101. Le serveur répond correctement à la copie, mais le paquet original déclenche un **ICMP Port unreachable** quasi-instantané. Le jeu reçoit l'ICMP en premier et considère la connexion échouée avant même de traiter la réponse valide.

De plus, même en injectant des paquets entrants avec sport corrigé (20101 → 0), Scapy créait des doublons — le jeu recevait à la fois la version originale et la version corrigée, ce qui causait un ACK flood (15-20 paquets Len=9 par cycle au lieu d'un).

### Tentative 3 — Frida (hook Winsock niveau processus)

Frida injecte un agent JavaScript dans le processus `DyingLightGame.exe` et hook les fonctions Winsock de `WS2_32.dll` :

- `sendto` / `WSASendTo` : intercepte les envois, corrige port dst 0 → 20101
- `recvfrom` / `WSARecvFrom` : intercepte les réceptions, corrige port src 20101 → 0

**Avantage** : fonctionne au niveau applicatif, indépendant du VPN.

**Problème initial** : `Module.findExportByName()` ne fonctionnait pas dans cette version de Frida. Résolu en énumérant manuellement les exports avec `Process.getModuleByName().enumerateExports()`.

**Problème d'endian** : port 20101 = `0x4E85`. Lu en little-endian par `readU16()` = `0x854E`. Première tentative utilisait `0x954E` (= 20117) — envoyait les paquets sur le mauvais port. Corrigé en `0x854E`.

**Résultat avec sendto uniquement** : les paquets partent vers `20101 → 20101`, la connexion réseau s'établit, échanges bidirectionnels avec de vrais paquets de données (Len=92, 152...). Mais le jeu affichait "connexion impossible" après un long écran noir.

**Résultat avec recvfrom activé** : hook recvfrom déclenchait des centaines de fois (le jeu poll en boucle), causait un ACK flood côté serveur, connexion instable.

---

## 4. Solution finale

**Frida avec uniquement le hook `sendto` / `WSASendTo`, sans toucher `recvfrom`.**

### Pourquoi ça fonctionne sans hook recvfrom

La socket du jeu est **non-connectée** (pas de remote address fixée dans `Get-NetUDPEndpoint`). Cela signifie que le jeu accepte les paquets entrants depuis n'importe quelle source — y compris depuis port 20101. Il n'est pas nécessaire de falsifier le port source des paquets entrants.

Le hook `recvfrom` était contre-productif : en modifiant les adresses sources après réception, il perturbait l'état interne du jeu et causait des boucles d'ACK.

**Ce qui suffit** : corriger uniquement le port de destination à l'envoi (0 → 20101). Le reste de la communication se fait normalement.

### Pourquoi le hook recvfrom causait l'ACK flood

Le jeu utilise probablement des completions IOCP (I/O Completion Ports) asynchrones pour la réception. Le hook `onLeave` de Frida se déclenche à chaque appel `recvfrom` même quand le buffer n'est pas encore rempli (polling), modifiant des adresses aléatoires et corrompant l'état de session.

---

## 5. Architecture de la solution

```
DyingLightGame.exe
    │
    ├── sendto(dst_ip, dst_port=0)
    │       ↑
    │   Frida hook (hook.js)
    │   → dst_port = 20101
    │       ↓
    └── sendto(dst_ip, dst_port=20101) → Radmin VPN → serveur ✓

Serveur (26.244.122.184:20101) reçoit sur le bon port
    → répond depuis 20101
    → Jeu reçoit depuis 20101 (accepté car socket non-connectée)
    → Connexion établie ✓
```

---

## 6. Fichiers

| Fichier           | Rôle                                                                       |
| ----------------- | -------------------------------------------------------------------------- |
| `hook.js`         | Hook Frida — corrige port 0 → 20101 dans sendto/WSASendTo                  |
| `launch.py`       | Launcher Python — s'attache à DyingLightGame.exe et charge hook.js         |
| `test.py`         | Script Scapy (approche abandonnée)                                         |
| `test_other.py`   | Script Scapy adapté pour l'autre joueur (approche abandonnée)              |
| `fix_zerotier.py` | Script WinDivert pour VPN compatible TUN (approche alternative non testée) |
| `diag.js`         | Script de diagnostic Frida — liste les modules réseau chargés              |

## 7. Utilisation

1. Lancer Dying Light
2. Lancer `dist\launch.exe`
3. Rejoindre la partie normalement

Seul le joueur **client** (celui qui rejoint) a besoin de faire tourner le fix. Le joueur serveur (celui qui héberge) n'en a pas besoin.
