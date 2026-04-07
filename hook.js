'use strict';

// Port 20101 en network byte order: bytes [0x4E,0x95] → readU16LE = 0x954E
const PORT_GAME_NET = 0x854E; // port 20101 en network byte order lu par readU16LE

function findExport(moduleName, funcName) {
    try {
        const mod = Process.getModuleByName(moduleName);
        const exports = mod.enumerateExports();
        for (let i = 0; i < exports.length; i++) {
            if (exports[i].name === funcName)
                return exports[i].address;
        }
    } catch(e) {}
    return null;
}

function fixSendAddr(addrPtr) {
    try {
        if (!addrPtr || addrPtr.isNull()) return false;
        if (addrPtr.readU16() !== 2) return false;       // AF_INET
        if (addrPtr.add(2).readU16() !== 0) return false; // port == 0
        addrPtr.add(2).writeU16(PORT_GAME_NET);
        return true;
    } catch(e) { return false; }
}

function fixRecvAddr(addrPtr) {
    try {
        if (!addrPtr || addrPtr.isNull()) return false;
        if (addrPtr.add(2).readU16() !== PORT_GAME_NET) return false; // port == 20101
        addrPtr.add(2).writeU16(0);
        return true;
    } catch(e) { return false; }
}

function hookFunc(moduleName, funcName, callbacks) {
    const addr = findExport(moduleName, funcName);
    if (!addr) {
        console.log('[!] ' + funcName + ' introuvable dans ' + moduleName);
        return;
    }
    try {
        Interceptor.attach(addr, callbacks);
        console.log('[+] Hook: ' + funcName + ' @ ' + addr);
    } catch(e) {
        console.log('[!] Echec hook ' + funcName + ': ' + e.message);
    }
}

function readPort(addrPtr) {
    try {
        if (!addrPtr || addrPtr.isNull()) return -1;
        const portNet = addrPtr.add(2).readU16();
        // convertir network byte order → host
        return ((portNet & 0xFF) << 8) | ((portNet >> 8) & 0xFF);
    } catch(e) { return -1; }
}

hookFunc('WS2_32.dll', 'sendto', {
    onEnter(args) {
        const port = readPort(args[4]);
        if (port === 0) {
            fixSendAddr(args[4]);
            console.log('[sendto] port 0 → 20101');
        } else if (port === 20101 || port === 20111) {
            console.log('[sendto] → port ' + port + ' (normal)');
        }
    }
});

hookFunc('WS2_32.dll', 'WSASendTo', {
    onEnter(args) {
        const port = readPort(args[5]);
        if (port === 0) {
            fixSendAddr(args[5]);
            console.log('[WSASendTo] port 0 → 20101');
        } else if (port === 20101 || port === 20111) {
            console.log('[WSASendTo] → port ' + port + ' (normal)');
        }
    }
});

// recvfrom desactive - test sans correction source port


console.log('[*] Hooks installes.');
