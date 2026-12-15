# Pi Jellyfish Tank

## 專案簡介

- 本專題規劃製作一個部署在 Raspberry Pi 的個人互動式電子水母缸。
- 使用者可用手機或電腦瀏覽器操作同一個魚缸；在家中可經區域網路使用，外出時則規劃透過 AWS 中繼連回家中的 Pi。
- 使用者每天寫一篇日記與店主互動，即可領取一份飼料。獎勵不依內容、情緒或品質評分，也不因漏寫而受罰。
- 第一版不接 AI；店主先使用固定回應。日記保存在專案的 Raspberry Pi，登入後只能讀取自己的日記。
- 目前原型已提供帳號註冊、登入、個人魚缸，以及日記與每日飼料。AWS 中繼及裝置配對仍在規劃。

## 使用資源

- **硬體設備**：Raspberry Pi 作為個人魚缸伺服器；手機、平板或筆電作為操作裝置。
- **網路與遠端連線**：家用區域網路；AWS 上的公開入口預計只負責中繼連線，Pi 主動建立到 AWS 的加密反向隧道，避免要求使用者在家用路由器開入站埠。使用者已確認現有 AWS 免費額度足以支援本專題原型，部署時仍會查看實際用量。
- **伺服器與軟體**：Raspberry Pi Linux、Nginx、Python、SQLite、Docker Compose、原生 JavaScript Canvas。
- **畫面資源**：第一版預計以程式繪製像素風魚缸、水母、飼料和投餵口，不依賴外部 CDN 或生成式 AI API；外網連線仍需 AWS 中繼。

## 技術概覽

- **Pi 上的 Nginx**：提供前端網頁、處理 HTTPS，並將 API 請求轉送至 Python 模擬服務。
- **Python 與 SQLite**：帳號與登入工作階段存於 `data/accounts.sqlite3`。每個帳號有自己的 SQLite 檔案，保存魚缸、日記及每日領取紀錄。
- **AWS 中繼**：預計使用 AWS 公開入口和 TCP/TLS 直通，把外部瀏覽器的加密連線轉送到 Pi。日記資料庫仍在 Pi，但外網請求會經過 AWS；Pi 的 Nginx 才會終止瀏覽器的 HTTPS，AWS 不應終止這層 TLS。Pi 需要替公開網域設定並續期 HTTPS 憑證。反向隧道的具體工具和憑證更新方式仍待確認。
- **背景模擬與瀏覽器畫面**：Pi 上的單一模擬程序持續更新共用的外框位置、旋轉、水波、水流、水母姿態、飼料與碰撞。瀏覽器收到狀態後在本機補間，依照橫幅或直幅尺寸畫出 Canvas 2D 水面、水花、水草和像素角色。
- **裝置配對**：規劃由使用者在家中建立一次性配對碼。配對碼應由安全隨機數產生、限時、單次使用並限制猜測次數；配對成功後以 HTTPS 保護的 `Secure`、`HttpOnly`、`SameSite` 裝置 session 登入，遺失裝置時可撤銷 session。
- **日記日誌保護**：日記透過 POST 本文傳送，不放在網址或 query string；AWS 中繼只記錄必要的連線資訊，Nginx 和 Flask 不記錄日記本文、配對碼或 session token。

## 執行流程

- **環境與硬體準備**：在 Pi 安裝 Docker 和 Compose，設定資料保存路徑、TLS 憑證及網站連接埠；AWS 中繼和 Pi 的持續反向隧道需分別設定。
- **初次配對**：在家中連上 Pi，產生一次性配對碼，再於要使用的手機或電腦瀏覽器完成配對。後續外出時使用同一個已配對裝置連線。
- **日記與領取飼料**：每個魚缸依本地日期每天最多領取一份飼料。送出日記後飼料自動由投餵口落入魚缸；內容不由 AI 或情緒分析判斷。
- **進食與飽食度**：未被吃掉的飼料留在魚缸，不能因關閉瀏覽器或重新整理而消失；Pi 上的模擬程序持續讓水母游動、飼料漂移並判定碰撞。只有水母實際碰到飼料時才增加飽食度，同一顆飼料只能計算一次。飽食度會依經過時間下降，並限制在 0 到 100。
- **狀態保存**：日記、每日領取紀錄、未吃飼料及水母狀態由 Pi 上的 SQLite 保存；在不同裝置登入同一帳號會看到同一缸，不同帳號的魚缸彼此獨立。

## 系統流程圖

- **輸入與偵測層**：手機觸控或電腦方向鍵、空白鍵控制水流和魚缸；日記送出後觸發每日飼料領取。
- **外部連線層**：外部瀏覽器以 HTTPS 連至 AWS 公開入口；AWS 經由 Pi 主動建立的反向隧道，直通轉送加密連線。
- **邏輯與控制層**：Pi 上的 Nginx 提供頁面並轉送 API；Python 管理日記、領取規則和水母狀態；常駐模擬程序處理游動、飼料運動與碰撞；SQLite 保存持久狀態。
- **輸出與回饋層**：Canvas 顯示水面、水母、飼料和進食回饋；飼料只有被吃到後才更新飽食度。

## 用法

- **本機開發**：在專案目錄執行 `python simulation.py`，開啟 [本機水母缸](http://127.0.0.1:8000)。也可執行 `docker compose up -d`，開啟 [Compose 水母缸](http://localhost:8080)。一般瀏覽器視窗和無痕視窗可以各登入一個帳號；同一個瀏覽器設定檔的分頁共用登入。
- **帳號隔離測試**：執行 `python -m unittest -v test_account_isolation`。測試會啟動本機服務並使用暫存資料目錄。
- **原本的魚缸資料**：單缸版的 `data/tank.sqlite3` 留在原處。新帳號一律建立新魚缸，舊缸資料未指派給任何帳號。
- **家中使用**：同一個區域網路內的已配對裝置可直接連到 Pi。
- **外出使用**：已配對的瀏覽器連到 AWS 公開入口，由隧道轉送到家中的 Pi；不把 SQLite 資料庫搬到 AWS。
- **瀏覽器關閉或遠端斷線**：Pi 持續模擬水母和飼料；AWS、家用網路或隧道中斷時，使用者暫時無法遠端觀看和操作，但不會因此暫停 Pi 上的魚缸。連線恢復後，瀏覽器重新取得最新狀態。
- **裝置管理**：遺失或不再使用的裝置可撤銷其 session；需重新配對時，在家中產生新的限時配對碼。
- **資料備份**：SQLite 資料保存在 Pi 的主機資料夾；部署說明完成後會補上備份與還原步驟。
- **公網部署**：在使用 HTTPS 的 Compose 部署環境設定 `TANK_SECURE_COOKIE=1`，讓登入 Cookie 只透過 HTTPS 傳送。AWS 中繼和憑證更新仍待驗證。

## 驗收條件

- 在開發電腦和 Raspberry Pi 上能啟動服務；確認部署映像支援實際使用的 Pi 架構。
- 手機直向或橫向畫面均可操作；手機按鈕和筆電鍵盤控制水流與投餵。
- 水母能自行游動；放開水流控制後，水流逐漸衰減，水母和飼料仍會漂移一段時間。
- 每日領取後飼料自動投放；投放本身不增加飽食度，水母吃到後才增加，且同一顆飼料不會重複計算。
- 每個魚缸每天最多領一次飼料；連續送出或從多個裝置操作都不能重複領取。
- 飽食度隨時間下降並保持在 0 到 100；重新整理、重啟 Pi 端服務後，日記、未吃飼料和飼養狀態仍可讀取。
- 關閉所有瀏覽器一段時間後重新開啟，確認 Pi 上的模擬仍有推進，並可能已完成水母進食；瀏覽器恢復連線後顯示最新狀態。
- 在家用 Wi-Fi 外測試外部瀏覽器經 AWS 中繼連回 Pi；確認 Pi 不需開放家用路由器的入站服務埠。
- 確認 AWS 端未終止瀏覽器 TLS；以測試日記文字檢查 AWS 中繼與 Pi 的 Nginx、Flask 日誌，確認不含日記本文、配對碼或 session token。
- 配對碼只能使用一次、會逾時，錯誤嘗試會受限；成功配對後能撤銷裝置 session。
- 日記重新顯示時按純文字安全處理，不執行日記中的 HTML 或 JavaScript。
- 確認 Compose 重建容器後 SQLite 資料仍存在，並演練一次資料備份與還原。
- 若沒有實體 Pi、AWS 遠端環境或外網裝置可測，須明確列出未完成的實機驗收項目。

## 參考文獻

- **介面像素字型**：[俐方體 11 號 Cubic 11（SIL OFL 1.1）](https://github.com/ACh-K/Cubic-11)，授權文件隨字型放在 `web/`。

- **水母翻身**：部分水母利用平衡囊感知重力，並主動調整游動姿態。魚缸中的翻身速度是為畫面設定的近似值。[水母游動型態研究，Nature Communications（2024）](https://www.nature.com/articles/s41467-024-49848-z)

- **水母游動節奏**：參考 Hollowtide 在傘蓋收縮時向上推進的做法。本原型由 Python 計算每次收縮帶來的速度變化，再由 Canvas 2D 依同一個收縮進度繪製像素傘蓋。[Hollowtide 的水母實作（MIT）](https://github.com/Richman-Tan/hollowtide#jellyfish)
- **外框旋轉、水面與水花**：參考 fluid-sim-games 的容器座標重力和撞壁泡沫，以及 water-waves-simulation 的波浪傳播與衰減。本原型以 Canvas 2D 繪製有慣性的重力水面、反彈浪頭和像素水花。[fluid-sim-games](https://github.com/UlrikSandberg/fluid-sim-games#3d-sandbox-scene) · [water-waves-simulation（MIT）](https://github.com/Azzy380/water-waves-simulation)
- **Nginx TCP 中繼**：[ngx_stream_proxy_module](https://nginx.org/en/docs/stream/ngx_stream_proxy_module.html)
- **Nginx 請求日誌**：[ngx_http_log_module](https://nginx.org/en/docs/http/ngx_http_log_module.html)
- **AWS 設備隧道**：[AWS IoT Secure Tunneling](https://docs.aws.amazon.com/iot/latest/developerguide/secure-tunneling-what-is.html)（作為隧道模式參考；是否採用該服務待評估）
- **配對碼與 session**：[OWASP Multifactor Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html)、[OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- **Docker Compose、Flask、SQLite**：[Docker Compose](https://docs.docker.com/compose/)、[Flask](https://flask.palletsprojects.com/)、[SQLite](https://www.sqlite.org/docs.html)
- **課程資料與其他參考素材**：待補。
