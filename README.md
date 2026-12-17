# Pi Jellyfish Tank｜Pi 水母缸

## Concept Development

我們想做一個可以每天回來看一眼的小魚缸。寫一篇日記，店主會回一句話，投餵口也會掉下一顆飼料。水母平常會自己游動，晃一晃還能看到浪花和水草跟著動。魚缸跑在 Raspberry Pi 上，關掉網頁後還是會繼續跑。換手機或電腦時，登入同一個帳號就能接著養。

## Implementation Resources

- 1 台 Raspberry Pi，跑水母缸網站和背景模擬，也存放 SQLite 資料。部署使用 Debian 13（ARM64）。
- 手機和電腦，用瀏覽器操作魚缸。
- AWS 公網入口。Raspberry Pi 主動建立 SSH 反向隧道，讓外網的瀏覽器可以連回 Pi。
- 這次沒有額外花費，AWS 使用免費額度。

## Existing Library/Software

- Python 標準函式庫的 `http.server` 提供 API，`sqlite3` 保存帳號、日記和魚缸狀態。
- HTML、CSS、原生 JavaScript 和 Canvas 2D 用來做介面、畫水波和水母。手機的晃動和傾斜透過瀏覽器的 Device Motion API 讀取。
- Docker Compose 啟動區網版的 Nginx 和 Python。Nginx 提供網頁，並把 `/api/` 請求轉給 Python。
- 公網版用 systemd 管理 Pi 上的 Python 服務和 SSH 反向隧道。

## 系統架構

```mermaid
flowchart LR
    LAN["區網內的手機或電腦"]
    Remote["外網的手機或電腦"]
    AWS["AWS 公網入口"]

    subgraph Pi["Raspberry Pi"]
        Nginx["Nginx<br/>提供網頁、轉送 API"]
        Local["Compose 的 Python 服務<br/>魚缸模擬與 API"]
        Public["systemd 的 Python 服務<br/>網頁、魚缸模擬與 API"]
        LocalDB[("區網版 SQLite")]
        PublicDB[("公網版 SQLite")]

        Nginx -->|API| Local
        Local -->|讀寫| LocalDB
        Public -->|讀寫| PublicDB
    end

    LAN -->|"區網 IP:8080"| Nginx
    Remote -->|HTTPS| AWS
    AWS -->|SSH 反向隧道| Public
```

Pi 主動連到 AWS 建立 SSH 反向隧道，讓公網請求能沿隧道回到 Pi。兩種部署的 SQLite 都留在 Pi，各自使用自己的資料目錄。同一個部署內，手機和電腦登入同一帳號就會讀到同一缸。

## Implementation Process

1. 一開始先做一個共用的魚缸，讓 Pi 持續算水母游動、飼料位置和碰撞。後來加了註冊和登入，每個帳號各用一份 SQLite 存自己的魚缸、日記和每日領取紀錄。
2. 投餵分成「飼料落進缸裡」和「水母吃到」兩步。水母碰到飼料時才加飽食度。沒吃完的飼料也會存起來，重啟服務後能接著跑。
3. 透過外網操作時，等伺服器回應才畫水波會有延遲。我們讓瀏覽器先畫出拖曳帶起的浪，再把收到的狀態接順。
4. 手機的動作感測需要安全的網頁環境，所以測試站用 HTTPS。電腦拖曳旋轉時，手機上的缸框會繞中心同步旋轉。手機傾斜和晃動時，手機缸框保持直立，水流和水波會跟著變化。

帳號隔離測試用暫存資料庫檢查兩個帳號的日記、飼料紀錄和魚缸狀態。執行方式如下。

```bash
python -m unittest -v test_account_isolation
```

## Knowledge from Lecture

- **Nginx 反向代理**。區網版用 Nginx 提供網頁，收到 `/api/` 請求時再轉給 Python。
- **Docker Compose**。用一份 `compose.yaml` 啟動 Nginx 和 Python，並把主機的 `./data` 掛進容器。重建容器後，原本的魚缸和日記還在。

## Installation

如果只想試玩，可以直接開啟[公網測試站](https://pi-jellyfish-tank.duckdns.org/)。

要在自己的電腦或 Raspberry Pi 上跑，先用 Git 下載專案。

```bash
git clone https://github.com/YuKiMonsterK/pi-jellyfish-tank.git
cd pi-jellyfish-tank
```

**用 Python 跑**。專案的容器使用 Python 3.13，直接在本機跑也只用到 Python 標準函式庫。

```bash
python simulation.py
```

開啟[本機水母缸](http://127.0.0.1:8000)。

**用 Docker Compose 跑**。電腦或 Pi 要先有 Docker 和 Compose。

```bash
docker compose up -d
```

在同一台電腦開啟 [Compose 水母缸](http://localhost:8080)。如果是部署在 Pi，區網內的手機或電腦可以用 Pi 的 IP 加上 `8080` 埠開啟。

**調試模式**需要在啟動 Python 或 Docker Compose 前設定 `TANK_DEBUG=1`。在 PowerShell 用 `$env:TANK_DEBUG = "1"`。在 Linux 可用 `TANK_DEBUG=1 python3 simulation.py`。登入後展開「魚缸調試」，可以調整水母飽食度，或重置今日飼料領取資格並保留日記紀錄。這個開關會對該服務的全部帳號開啟調試功能，適用於獨立測試環境。

## Usage

1. 註冊並登入，就會看到自己的水母缸。換裝置時登入同一個帳號即可接著養。
2. 送出當天第一篇日記，店主會回話，投餵口也會掉下一顆飼料。同一天還能繼續寫日記，每天限領一份。
3. 水母吃到飼料後，飽食度會加 20，上限是 100。每跨一天扣 10 點，最低扣到 0。
4. 在電腦上可以用滑鼠拖曳或甩動黃色外框，放手後外框會慢慢回正。手機用支援動作感測的瀏覽器開 HTTPS 網頁，傾斜或晃動手機就能帶動水流。如果瀏覽器跳出動作感測權限，點允許即可。
5. 吃飽的水母晃到一定程度會吐出飼料，過一會兒會游去吃回來。水母爆散或飽食度掉到 0 時，可以按「重生」。

## Job Assignment

第 6 組

| 成員 | 做的事 |
| --- | --- |
| 王世儀 | 網頁框架、水母運作、感測器及拖移搖晃。 |
| 謝宇臻 | 日記、餵食。 |
| 吳芳慈 | AWS 中繼通道架設。 |
| 陳芝妮 | 使用者測試及回饋。 |

## References

- [LSA 期末專案 README 範本](https://github.com/NCNU-OpenSource/final-project-readme-template/blob/master/template/README.md)
- 像素字型使用俐方體 11 號。[Cubic 11](https://github.com/ACh-K/Cubic-11) · [字型授權](web/Cubic_11-OFL.txt)
- 水母的收縮推進與翻身參考。[Hollowtide](https://github.com/Richman-Tan/hollowtide#jellyfish) · [水母游動研究](https://www.nature.com/articles/s41467-024-49848-z)
- 水面和撞壁水花參考。[fluid-sim-games](https://github.com/UlrikSandberg/fluid-sim-games#3d-sandbox-scene) · [water-waves-simulation](https://github.com/Azzy380/water-waves-simulation)
