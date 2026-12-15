// ENet's socket layer in the browser, where UDP isn't available. Packets go
// through a JavaScript bridge the page sets up (web/netplay.js) that carries
// them to other players over WebRTC data channels.
//
//   Module.qznet.send(addr, Uint8Array)          packet out
//   Module.qznet.inbox: [{from: addr, data}]     packets in
//   Module.qznet.gone: [addr]                    players who have left
//   Module.qznet.wake()                          set here while waiting
//
// Addresses are virtual "a.b.c.d:port" strings that the page assigns.
#include "compat.h"
#include "enet.h"
#include "web.h"
#include <emscripten.h>
#include <arpa/inet.h>

EM_JS(int, js_have_packet, (), { return Module.qznet && Module.qznet.inbox.length ? 1 : 0; });
EM_ASYNC_JS(void, js_wait_packet, (double ms), {
    const net = Module.qznet;
    await new Promise((resolve) => {
        const done = () => { clearTimeout(timer); if (net) net.wake = null; resolve(); };
        const timer = setTimeout(done, ms);
        if (net) net.wake = done;
    });
});
EM_JS(void, js_send, (const char *to, const void *buf, int len), {
    const net = Module.qznet;
    if (net) net.send(UTF8ToString(to), HEAPU8.slice(buf, buf + len));
});
// Copies the next packet into buf and returns its length (0 = none).
EM_JS(int, js_recv, (void *buf, int max, unsigned char *ip, int *port), {
    const net = Module.qznet;
    while (net && net.inbox.length) {
        const p = net.inbox.shift();
        const m = p.from.split(':').join('.').split('.').map(Number);
        if (m.length !== 5 || !p.data.length || p.data.length > max) continue;
        HEAPU8.set(p.data, buf);
        for (let i = 0; i < 4; i++) HEAPU8[ip + i] = m[i];
        HEAP32[port >> 2] = m[4];
        return p.data.length;
    }
    return 0;
});

EM_JS(int, js_gone, (char *addr, int len), {
    const net = Module.qznet;
    if (!net || !net.gone.length) return 0;
    stringToUTF8(net.gone.shift(), addr, len);
    return 1;
});

// ENet addresses are IPv6; IPv4 ones are stored in the last four bytes.
static void setHost(ENetAddress *a, const unsigned char *ip)
{
    memset(&a->host, 0, sizeof(a->host));
    a->host.s6_addr[10] = a->host.s6_addr[11] = 0xff;
    memcpy(&a->host.s6_addr[12], ip, 4);
    a->sin6_scope_id = 0;
}

extern "C" {
int enet_initialize(void) { return 0; }
void enet_deinitialize(void) {}
enet_uint64 enet_host_random_seed(void) { return (enet_uint64)(emscripten_random() * 4294967296.0); }

int enet_address_set_host_ip(ENetAddress *address, char *name)
{
    in_addr in;
    if (!inet_pton(AF_INET, name, &in)) return -1;
    setHost(address, (unsigned char *)&in);
    return 0;
}
int enet_address_set_host(ENetAddress *address, char *name) { return enet_address_set_host_ip(address, name); }
int enet_address_get_host_ip(ENetAddress *address, char *name, size_t len)
{
    return inet_ntop(AF_INET, &address->host.s6_addr[12], name, len) ? 0 : -1;
}
int enet_address_get_host(ENetAddress *address, char *name, size_t len) { return enet_address_get_host_ip(address, name, len); }

// One bridge per page, so every socket is the same socket.
ENetSocket enet_socket_create(ENetSocketType) { return 1; }
void enet_socket_destroy(ENetSocket) {}
int enet_socket_bind(ENetSocket, ENetAddress *) { return 0; }
int enet_socket_get_address(ENetSocket, ENetAddress *) { return 0; }
int enet_socket_set_option(ENetSocket, ENetSocketOption, int) { return 0; }
int enet_socket_get_option(ENetSocket, ENetSocketOption, int *value) { *value = 0; return 0; }
int enet_socket_listen(ENetSocket, int) { return -1; }
int enet_socket_connect(ENetSocket, ENetAddress *) { return -1; }
ENetSocket enet_socket_accept(ENetSocket, ENetAddress *) { return ENET_SOCKET_NULL; }
int enet_socket_shutdown(ENetSocket, ENetSocketShutdown) { return 0; }

int enet_socket_send(ENetSocket, ENetAddress *address, ENetBuffer *buffers, size_t count)
{
    static unsigned char packet[65536];
    size_t n = 0;
    for (size_t i = 0; i < count; i++)
    {
        if (n + buffers[i].dataLength > sizeof(packet)) return -1;
        memcpy(packet + n, buffers[i].data, buffers[i].dataLength);
        n += buffers[i].dataLength;
    }
    char to[64], ip[INET_ADDRSTRLEN];
    enet_address_get_host_ip(address, ip, sizeof(ip));
    snprintf(to, sizeof(to), "%s:%d", ip, address->port);
    js_send(to, packet, (int)n);
    return (int)n;
}
int enet_socket_receive(ENetSocket, ENetAddress *address, ENetBuffer *buffers, size_t)
{
    unsigned char ip[4];
    int port = 0;
    int const n = js_recv(buffers[0].data, (int)buffers[0].dataLength, ip, &port);
    if (n && address)
    {
        setHost(address, ip);
        address->port = port;
    }
    return n;
}
int enet_socketset_select(ENetSocket, ENetSocketSet *, ENetSocketSet *, enet_uint32) { return -1; }
int enet_socket_wait(ENetSocket, enet_uint32 *condition, enet_uint64 timeout)
{
    if (!js_have_packet() && timeout)
    {
        js_wait_packet((double)timeout);
        web_turns++;
    }
    *condition = js_have_packet() ? ENET_SOCKET_WAIT_RECEIVE : ENET_SOCKET_WAIT_NONE;
    return 0;
}
}

ENetPeer *web_GonePeer(ENetHost *host)
{
    char gone[64];
    while (js_gone(gone, sizeof(gone)))
        for (size_t i = 0; i < host->peerCount; i++)
        {
            ENetPeer *p = &host->peers[i];
            char ip[INET_ADDRSTRLEN], addr[64];
            if (p->state == ENET_PEER_STATE_DISCONNECTED) continue;
            enet_address_get_host_ip(&p->address, ip, sizeof(ip));
            snprintf(addr, sizeof(addr), "%s:%d", ip, p->address.port);
            if (!strcmp(addr, gone)) return p;
        }
    return nullptr;
}
