const {ipcRenderer}=require('electron');
addEventListener('mousedown',()=>ipcRenderer.send('probe:click'));
