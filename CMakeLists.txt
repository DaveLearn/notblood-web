# Builds NotBlood for the browser, using the engine's own 8-bit software
# renderer. Source lists follow engine/GNUmakefile.
cmake_minimum_required(VERSION 3.24)
project(notblood-web C CXX)
if(NOT EMSCRIPTEN)
  message(FATAL_ERROR "Configure with emcmake (see pixi.toml)")
endif()
set(CMAKE_CXX_STANDARD 14)
set(CMAKE_C_STANDARD 11)
add_compile_options("-ffile-prefix-map=${CMAKE_SOURCE_DIR}/=")
set(SRC ${CMAKE_SOURCE_DIR}/engine/source)

file(GLOB ENGINE CONFIGURE_DEPENDS ${SRC}/build/src/*.c ${SRC}/build/src/*.cpp)
# The editor, other platforms' layers, and (last line) everything OpenGL.
list(FILTER ENGINE EXCLUDE REGEX "/(sdlayer12|sdlkeytrans|startgtk\\.editor|startwin\\.editor|build|config|winbits|wiibits|winlayer|rawinput|gtkbits|dynamicgtk|animvpx)\\.cpp$")
list(FILTER ENGINE EXCLUDE REGEX "/(glbuild|glsurface|mdsprite|polymer|polymost|tilepacker|voxmodel)\\.cpp$")

file(GLOB GAME CONFIGURE_DEPENDS ${SRC}/blood/src/*.cpp)
list(FILTER GAME EXCLUDE REGEX "/(m32[a-z]*|mapedit|startgtk\\.game|startwin\\.game)\\.cpp$")

file(GLOB MACT CONFIGURE_DEPENDS ${SRC}/mact/src/*.cpp)
file(GLOB AUDIO CONFIGURE_DEPENDS ${SRC}/audiolib/src/*.cpp)
list(FILTER AUDIO EXCLUDE REGEX "/(music_external|driver_directsound|driver_winmm|driver_alsa)\\.cpp$")
file(GLOB XMP CONFIGURE_DEPENDS ${SRC}/libxmp-lite/src/*.c)
file(GLOB SMACKER CONFIGURE_DEPENDS ${SRC}/libsmackerdec/src/*.cpp)
file(GLOB IMGUI CONFIGURE_DEPENDS ${SRC}/imgui/src/*.cpp)
list(FILTER IMGUI EXCLUDE REGEX "/imgui_impl_(win32|opengl3)\\.cpp$")

add_executable(notblood ${ENGINE} ${GAME} ${MACT} ${AUDIO} ${XMP} ${SMACKER} ${IMGUI} ${SRC}/blood/rsrc/game_icon.c port/web.cpp port/net_web.cpp)
target_include_directories(notblood PRIVATE port ${SRC}/blood/src ${SRC}/build/include ${SRC}/build/src ${SRC}/mact/include ${SRC}/glad/include
  ${SRC}/audiolib/include ${SRC}/imgui/include ${SRC}/libsmackerdec/include ${SRC}/libxmp-lite/include
  ${SRC}/libxmp-lite/include/libxmp-lite ${SRC}/libxmp-lite/src)
target_compile_definitions(notblood PRIVATE RENDERTYPESDL=1 SDL_TARGET=2 NOASM NDEBUG NOONE_EXTENSIONS
  HAVE_VORBIS HAVE_XMP)
set_source_files_properties(${XMP} PROPERTIES COMPILE_DEFINITIONS
  "HAVE_ROUND;LIBXMP_CORE_PLAYER;LIBXMP_NO_PROWIZARD;LIBXMP_NO_DEPACKERS;BUILDING_STATIC")
set(PORTS --use-port=sdl2)
# -fno-strict-aliasing and friends match the engine's own build.
target_compile_options(notblood PRIVATE ${PORTS} -O3 -flto -w -funsigned-char -fno-strict-aliasing -fno-threadsafe-statics
  $<$<COMPILE_LANGUAGE:CXX>:-fexceptions>)
# The game's menus, network waits and main loop all block, so Asyncify lets
# them hand control back to the browser.
target_link_options(notblood PRIVATE ${PORTS} -O3 -flto -fexceptions -sASYNCIFY -sASYNCIFY_STACK_SIZE=262144 -sSTACK_SIZE=4MB
  -sMODULARIZE -sEXPORT_NAME=createNotBlood -sENVIRONMENT=web -sALLOW_MEMORY_GROWTH -sINITIAL_MEMORY=256MB
  -sFORCE_FILESYSTEM -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 -lidbfs.js
  -sEXPORTED_RUNTIME_METHODS=FS,IDBFS,callMain,ENV,ccall -sEXPORTED_FUNCTIONS=_main,_malloc,_free)
option(PROFILE "Keep function names, for profiling" OFF)
if(PROFILE)
  target_link_options(notblood PRIVATE --profiling-funcs)
endif()
