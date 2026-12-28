// Loaded only by the local debug CLI, not registered as an agent MCP tool.
rpc.exports.hoversnapshot = () => onMainThread(()=>readInspectionScene({include_inventory:true}));
rpc.exports.hoverframe = () => onMainThread(debugHoverFrame);

function debugHoverFrame() {
  const cameraPointer = native.sceneManager(ptr(0)).readPointer().add(0x100).readPointer().add(0x70).readPointer();
  if (!cameraPointer.isNull() && cameraPointer.add(0x60).readU8()) return {status:'camera_animating'};
  const {camera,renderer} = getInspectionCamera();
  const view = native.sceneManager(ptr(0)).readPointer();
  const cursor = Memory.alloc(8);
  // Keep cursor coordinates in Qt logical pixels, including high-DPI displays.
  exported('?pos@QCursor@@SA?AVQPoint@@XZ','pointer',['pointer'],Process.getModuleByName('Qt5Gui.dll'))(cursor);
  const x=cursor.readS32(), y=cursor.add(4).readS32();
  const map = exported('?mapFromGlobal@QWidget@@QEBA?AVQPoint@@AEBV2@@Z','pointer',['pointer','pointer','pointer'],widgets);
  const local = Memory.alloc(8); map(view,local,cursor);
  const width=exported('?width@QWidget@@QEBAHXZ','int',['pointer'],widgets)(view);
  const height=exported('?height@QWidget@@QEBAHXZ','int',['pointer'],widgets)(view);
  const under=exported('?widgetAt@QApplication@@SAPEAVQWidget@@HH@Z','pointer',['int','int'],widgets)(x,y);
  const belongs=!under.isNull() && (under.equals(view) || exported('?isAncestorOf@QWidget@@QEBA_NPEBV1@@Z','bool',['pointer','pointer'],widgets)(view,under));
  const position=[local.readS32(),local.add(4).readS32()];
  const models=readModels().models;
  const user32=Process.getModuleByName('user32.dll'),foreground=exported('GetForegroundWindow','pointer',[],user32)(),pid=Memory.alloc(4);
  exported('GetWindowThreadProcessId','uint32',['pointer','pointer'],user32)(foreground,pid);
  const window=exported('?window@QWidget@@QEBAPEAV1@XZ','pointer',['pointer'],widgets)(view);
  const origin=Memory.alloc(8),offset=Memory.alloc(8),zero=Memory.alloc(8).writeS64(0);
  exported('?mapToGlobal@QWidget@@QEBA?AVQPoint@@AEBV2@@Z','pointer',['pointer','pointer','pointer'],widgets)(view,origin,zero);
  exported('?mapTo@QWidget@@QEBA?AVQPoint@@PEBV1@AEBV2@@Z','pointer',['pointer','pointer','pointer','pointer'],widgets)(view,offset,window,zero);
  const owner={hwnd:exported('?winId@QWidget@@QEBA_KXZ','pointer',['pointer'],widgets)(window).toString(),
    qt_width:exported('?width@QWidget@@QEBAHXZ','int',['pointer'],widgets)(window),
    qt_height:exported('?height@QWidget@@QEBAHXZ','int',['pointer'],widgets)(window),
    offset_x:offset.readS32(),offset_y:offset.add(4).readS32()};
  return {camera:readViewportCamera(camera),viewport:{width,height,left:origin.readS32(),top:origin.add(4).readS32(),owner,renderer_width:renderer.add(0x80).readS32(),renderer_height:renderer.add(0x84).readS32()},
    foreground_studio:pid.readU32()===Process.id,
    cursor:{screen:[x,y],local:position,inside:belongs && position[0]>=0 && position[0]<width && position[1]>=0 && position[1]<height},
    visible_model_ids:models.filter(m=>m.visible).map(m=>m.id),model_signature:models.map(m=>[m.id,m.group_ids]),
    setup:activeSetupKey()===1?'bottom':'top',simulation_active:readSimulationState().active};
}
