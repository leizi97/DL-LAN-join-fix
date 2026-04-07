# Dying Light LAN over Radmin VPN — Diagnostic & Root Cause

## Contexte

L'utilisateur cherche à jouer à Dying Light en LAN via Radmin VPN avec un autre joueur.
La nouvelle version du jeu ne parvient pas à établir la connexion alors que l'ancienne version fonctionnait.

---

## Symptôme observé (Wireshark)

**Ancienne version (fonctionnelle) :**
```
26.180.167.31 → 26.98.0.22    UDP  20101 → 20101  (gros paquets, 178-1012 bytes)
26.98.0.22    → 26.180.167.31  UDP  20101 → 20101
```

**Nouvelle version (cassée) :**
```
Phase 1 — Discovery (port 20111)
26.180.167.31 → 255.255.255.255  UDP  20111 → 20111  (broadcast LAN)
26.244.122.184 → 26.180.167.31   UDP  20111 → 20111  (réponse serveur)

Phase 2 — Connexion (échoue)
26.180.167.31 → 26.244.122.184   UDP  20101 → 0     ← port destination invalide
26.244.122.184 → 26.180.167.31   ICMP  Destination unreachable (Port unreachable)
```

Le client envoie ses paquets de connexion vers le **port 0** au lieu du port 20101.

---

## Root cause

### La nouvelle version a séparé discovery et jeu sur deux ports différents

- **Port 20111** : nouveau port de lobby/discovery (absent de l'ancienne version)
- **Port 20101** : port de jeu (inchangé)

Dans l'ancienne version, tout passait sur 20101 — le client connaissait donc automatiquement le port de jeu du serveur. Dans la nouvelle version, la discovery se fait sur 20111, et le client doit apprendre le port de jeu (20101) depuis quelque part.

### Le port 20101 n'est pas dans les paquets de discovery

Analyse hex des paquets 20111 (26.244.122.184 → 26.180.167.31) :
- Contiennent : session ID ASCII (`000002a86ec66c437291f0dcb4d410edbb`), nom du joueur (`colerecache`), données TLV de lobby
- Ne contiennent **pas** : `4E 85` (port 20101 en big-endian) nulle part dans le payload

Broadcast client (26.180.167.31 → 255.255.255.255) :
- Même structure TLV, sans session ID ni nom joueur
- Ne contient pas non plus le port de jeu

**Conclusion** : la discovery 20111 n'échange pas le port de connexion. Le client doit le déterminer autrement.

### Le client tente de se connecter à port 0

Après la discovery, le client ouvre une socket UDP sur `26.180.167.31:20101` (confirmé via `Get-NetUDPEndpoint`) et envoie des paquets vers `26.244.122.184:0`.

Le serveur a bien une socket sur `26.244.122.184:20101` (confirmé aussi), mais le client ne le sait pas et utilise le port 0 — probablement une variable non initialisée dans le code du jeu, un bug de la nouvelle version où le port du pair n'est pas correctement résolu avant la tentative de connexion.

Le port 0 est rejeté par l'OS du serveur (ICMP Port unreachable) car aucune socket n'écoute sur le port 0.

---

## Pourquoi les solutions intermédiaires ont échoué

### Scapy + Radmin VPN

Scapy utilise Npcap (même driver que Wireshark) pour capturer les paquets — il **voit** le trafic Radmin. Mais il ne peut qu'**injecter** de nouveaux paquets, pas bloquer les originaux.

Résultat :
- Paquet original vers port 0 part quand même → ICMP unreachable revient
- Paquet injecté vers port 20101 arrive au serveur → le serveur répond
- Le jeu reçoit d'abord l'ICMP et considère la connexion échouée

### WinDivert + Radmin VPN

WinDivert se branche sur Windows Filtering Platform (WFP), qui opère au niveau de la pile réseau Windows. Radmin VPN utilise un driver TAP (layer 2 / NDIS) qui fonctionne **en dessous** de WFP.

WinDivert ne voit aucun paquet Radmin — confirmé : le script ne loggait rien alors que Wireshark voyait tout.

### Frida (hook Winsock)

Frida injecte dans le processus du jeu et hook `sendto` / `WSASendTo` au niveau applicatif. Cela fonctionne avec n'importe quel VPN.

Le hook `sendto` corrigeait bien le port 0 → 20101 (confirmé Wireshark : `20101 → 20101`).

Problème rencontré : le hook `recvfrom` pour corriger le port source entrant (20101 → 0) perturbait l'état interne du jeu. Le serveur envoyait une avalanche de petits paquets ACK (`Len=9`, ~15-20 par cycle au lieu d'un seul), signe que l'état de session du jeu était incohérent.

La correction `recvfrom` a été désactivée, mais la connexion ne s'établissait toujours pas — le jeu nécessite probablement que les paquets entrants proviennent du bon port source pour valider la session, via les completions IOCP asynchrones que notre hook `onLeave` ne capturait pas correctement.

---

## Solution envisagée

**WinDivert + VPN compatible (Tailscale/WireGuard)**

Tailscale utilise WireGuard dont le driver Windows (`wireguard-nt`) crée un adapter TUN layer 3 compatible avec WFP/WinDivert.

Avec WinDivert sur un adapter compatible :
- Le paquet vers port 0 est **intercepté et remplacé** (pas dupliqué)
- L'original n'existe plus sur le réseau
- Pas d'ICMP, pas de doublon, pas de confusion d'état côté jeu

Script prêt : `fix_zerotier.py` (adaptable pour Tailscale en changeant `MY_IP`).

---

## Fichiers du projet

| Fichier | Rôle |
|---|---|
| `test.py` | Script Scapy (approche initiale, limitée par Radmin TAP) |
| `test_other.py` | Même script adapté pour l'autre joueur |
| `hook.js` | Hook Frida (Winsock sendto/recvfrom) |
| `launch.py` | Launcher Python pour Frida |
| `fix_zerotier.py` | Script WinDivert pour VPN compatible TUN |
