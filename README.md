# Overtime

投影用的正計時器：一台裝置當大螢幕，另一台當後台遙控。純靜態網頁，沒有自己的後端，也不需要登入。

## 放上 GitHub Pages

```bash
git init -b main && git add . && git commit -m "Overtime"
gh repo create overtime --public --source=. --push
gh api -X POST repos/{owner}/overtime/pages -f "source[branch]=main" -f "source[path]=/"
```

一兩分鐘後網址是 `https://<你的帳號>.github.io/overtime/`。
不用 `gh` 的話：在 GitHub 建一個公開 repo、把檔案推上去，到 Settings → Pages 選 `main` 分支的根目錄。

## 使用

- **大螢幕**：打開網址，畫面會出現 QR 碼和六位數代碼。點一下畫面啟用聲音（瀏覽器規定），按 `F` 或點兩下進全螢幕。
- **後台**：用手機掃 QR；或在電腦打開網址，點右下角的九宮格輸入代碼。網址後面直接加 `#代碼` 也可以。
- **快捷鍵（後台）**：空白鍵或 Enter 歸零重計、`B` 響鈴、`S` 停止、上下鍵調整時限。

同一台大螢幕的代碼固定不變（存在該瀏覽器裡），後台網址可以加入書籤重複使用。

## 同步怎麼運作

兩端都主動連到免費的公共 MQTT 中繼，在以房號命名的頻道上交換訊息。清單在 `index.html` 的 `RELAYS`，三個中繼同時使用，任一個可用就能運作。

- 大螢幕是計時的唯一依據：它收到指令後用自己的時鐘記錄時間，再把狀態發布出去。狀態也存在大螢幕的瀏覽器裡，重新整理不會遺失。
- 後台會量測自己和大螢幕的時鐘差，所以兩台裝置的系統時間不準也沒關係。
- 大螢幕的頁面關掉時，後台按什麼都不會有反應，畫面右上會出現螢幕離線的標記。

限制：公共中繼沒有可用性保證；訊息內容對中繼方是公開的；知道代碼的人就能控制該房間。

## 鈴聲

`bell.mp3` 是程式合成的櫃檯鈴。要換成別的聲音，覆蓋這個檔案即可。

## 測試

```bash
npm i && npm test
```

不需要網路：測試會在本機起兩個中繼和一個靜態伺服器，用 Chrome 跑大螢幕與手機後台（`CHROME` 環境變數可指定 Chrome 路徑）。

## 授權

字型 Big Shoulders Display（SIL OFL 1.1）、MQTT.js（MIT）、qrcode-generator（MIT）、圖示取自 Lucide（ISC）。
