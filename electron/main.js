const{app,BrowserWindow}=require('electron');const path=require('path');
app.whenReady().then(()=>{const w=new BrowserWindow({width:480,height:880,autoHideMenuBar:true,
 icon:path.join(__dirname,'icon.png'),
 webPreferences:{webSecurity:false}});
w.loadFile('index.html');w.webContents.on('will-navigate',(e,u)=>{if(!u.startsWith('file://'))e.preventDefault()});w.webContents.setWindowOpenHandler(()=>({action:'deny'}))});
app.on('window-all-closed',()=>app.quit());
