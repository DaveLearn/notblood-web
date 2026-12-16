// Hooks the engine calls when built for the browser. See web.cpp, net_web.cpp.
#pragma once
#ifdef __EMSCRIPTEN__
#include <stdint.h>
// Shows an 8-bit frame through its palette, then waits for the next display
// frame (or about 1/30 s while the tab is hidden, so a host keeps running).
void web_ShowFrame(const uint8_t *pixels, int w, int h, const uint8_t *palette, float gamma, float contrast, float saturation);
// The main loop starts on a picture: web_Yield does nothing until it's shown.
void web_BeginFrame(void);
// Lets the browser run if it hasn't for a few milliseconds. For loops that
// poll events while waiting for something.
void web_Yield(void);
// Whether the page started this as a match with other players.
bool web_InMatch(void);
// Tells the page that the game has ended: 0 as asked, 3 because the match is over.
void web_Ended(int code);
// Counts the times the browser has had a turn.
extern unsigned web_turns;
// A connected player that the page says has gone, or null.
struct _ENetHost;
struct _ENetPeer;
struct _ENetPeer *web_GonePeer(struct _ENetHost *host);
#endif
