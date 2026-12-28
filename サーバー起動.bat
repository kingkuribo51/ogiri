@echo off
setlocal
cd /d "%~dp0" || exit /b 1
chcp 65001 >nul
title 誰喜利 サーバー
set "PORT=3189"
set "HOST=0.0.0.0"
where node.exe >nul 2>&1 || goto missing
if /i "%~1"=="--check" (
  node.exe -e "const io=require('./server');io.httpServer.listen(0,'127.0.0.1',async()=>{const r=await fetch('http://127.0.0.1:'+io.httpServer.address().port); console.log(r.status); process.exit(r.ok?0:1)})"
  exit /b
)
echo このPCで開くアドレス  http://127.0.0.1:3189/
echo 外部からの接続も受け付けます。停止するにはこのウィンドウを閉じてください。
node.exe server.js
if not errorlevel 1 exit /b 0
echo 起動に失敗しました。上のエラーを確認してください。
pause
exit /b 1
:missing
echo Node.js が見つかりません。
pause
exit /b 1
