# Dead-man's switch do scheduler

O `.github/workflows/tick.yml` corre a cada 5 minutos e é o scheduler do BetBet.
Além de chamar `/api/tick`, ele fala com um monitor externo (healthchecks.io):
um ping `/start` no início e um ping de sucesso (ou `/fail`) no fim. Se o
agendamento parar ou uma execução ficar pendurada, não chega ping nenhum e o
monitor avisa por email.

Enquanto o segredo `HEARTBEAT_PING_URL` não existir, os dois passos do heartbeat
saltam com um aviso (`::notice::` + `exit 0`). O tick continua a varrer e os
avisos de feed parado continuam a falhar o run; um monitor desarmado não pinta
todos os ticks de vermelho.

Enquanto o monitor não estiver armado, a única forma de seres avisado é o email
de falha do próprio GitHub Actions: liga-o primeiro, na secção 3.

## 1. Criar o check no healthchecks.io

1. Abre <https://healthchecks.io/> e cria a conta (registo por email; chega um
   email com um link de entrada, sem password).
2. No painel, escolhe **Add Check** (ou **+ New Check**).
3. Preenche:
   - **Name**: `BetBet scheduler`
   - **Period**: `1 hour`
   - **Grace Time**: `2 hours`

     O cron está escrito para 5 em 5 minutos, mas o GitHub não o entrega assim:
     mediu-se uma execução a cada ~70 min (pior intervalo: 130 min), de 6 a 10
     de dezembro de 2026 — os números estão na secção 6. Com `5 minutes` e
     `15 minutes` o check ficaria vermelho quase sempre. Uma hora de período
     mais duas de tolerância dão três horas sem ping antes do alarme: acima do
     pior intervalo medido, e cedo o bastante para uma paragem real.
   - **Start Keyword**: deixa vazio, ou `start` se quiseres usar o ping `/start`
     (o workflow já o envia, e o check aceita-o na mesma).
4. Guarda o check e abre-o. Copia o **Ping URL**, com a forma
   `https://hc-ping.com/<uuid>`. É esse valor que vai para o segredo — não o
   escrevas em ficheiros, issues, commits ou logs.
5. Confirma que o email de alertas do projeto está certo (o mesmo da conta). É
   para aí que vão os avisos de silêncio e de `/fail`.

## 2. Adicionar o segredo ao repositório

Na UI do GitHub, em `garrido14-code/betbet`:

1. **Settings** → **Secrets and variables** → **Actions**.
2. **New repository secret**.
3. **Name**: `HEARTBEAT_PING_URL` (exatamente assim).
4. **Secret**: cola o Ping URL copiado no passo 1 (sem barra final; o workflow
   acrescenta `/start` e `/fail`).
5. **Add secret**.

Também serve o GitHub CLI, que pede o valor sem o deixar no histórico do shell:

```bash
gh secret set HEARTBEAT_PING_URL --repo garrido14-code/betbet
# cola o Ping URL quando for pedido
```

O valor só é usado pelos passos do heartbeat; nunca é impresso nos logs.

## 3. Receber email quando um tick falhar

Até o healthchecks.io estar armado, é este email que te avisa de que o scheduler
parou. Configura-o na conta que é dona do repositório:

1. Abre <https://github.com/settings/notifications> (ou, no GitHub, o ícone de
   inbox no canto superior direito → **Manage notifications** →
   **Notification settings**).
2. Na secção **System**, na linha **Actions**, abre o dropdown que mostra
   **Don't notify**.
3. Escolhe **Email** (ou **On GitHub** se quiseres também a notificação na
   inbox do GitHub; as duas opções coexistem).
4. Escolhe **Only notify for failed workflows**, para não receber um email por
   cada tick verde, e clica **Save**.
5. Confirma que o repositório está a ser vigiado: em `garrido14-code/betbet`,
   botão **Watch** → **All Activity** (ou **Custom** com **Actions** marcado).
   Como o repositório é teu, já deves estar a vigiá-lo por omissão.

Duas regras do GitHub explicam quase todos os «não recebi o email»:

- Só recebes notificações dos runs **que tu disparaste**. Um tick agendado
  notifica quem criou o workflow, ou quem mudou o cron pela última vez, ou quem
  o reativou — hoje é a conta `garrido14-code`. Se outra conta mexer no cron, os
  avisos passam para essa conta.
- O email vai para o endereço primário da conta. Se não aparecer na inbox,
  procura em Spam/Promotions e cria um filtro para `notifications@github.com`
  com o assunto do workflow (`Run failed: Tick`).

Referência: [Managing GitHub Actions notifications](https://docs.github.com/en/subscriptions-and-notifications/how-tos/managing-github-actions-notifications).

## 4. Confirmar que o monitor está armado

1. Abre **Actions** → **Tick** → **Run workflow** (branch `main`).
2. Na execução, os passos devem ficar verdes:
   - `Announce the run to the dead-man's switch`
   - `Fail when the feed has not confirmed results`
   - `Sweep settlements`
   - `Fail when the sweep is stale or the last sweep failed`
   - `Report the run to the dead-man's switch`
3. No healthchecks.io, o check `BetBet scheduler` deve passar a **Up** e mostrar
   os pings recebidos.
4. Para testar o alarme sem estragar nada, usa o botão **Pause** do check e
   dispara um tick: o ping de sucesso não deve chegar e, ao fim da grace time,
   o monitor deve avisar. Retoma o check a seguir.

Se um tick ficar vermelho com `HEARTBEAT_PING_URL is not set`, o segredo não
existe ou tem outro nome — repete o passo 2. Se aparecer
`::warning::start ping failed` ou `::warning::failure ping failed`, o segredo
existe mas o Ping URL está errado.

## 5. Agendamento redundante

O cron do GitHub é *best effort*: sob carga ele atrasa e às vezes larga execuções
inteiras. A 8 de dezembro de 2026 o `Tick` correu às 11:29 e não voltou a correr
em quase uma hora, com um cron de cinco em cinco minutos.

### Já no repositório: `.github/workflows/tick-backup.yml`

Corre no minuto `1,6,11,…,56` (um minuto fora da grelha do `Tick`) e é um
**preenchedor de falhas**, não um segundo heartbeat:

1. lê `/api/scheduler/status`;
2. se o último tick do scheduler tem menos de 5 minutos, não faz nada (com o
   primário saudável não gasta nem uma chamada ao feed);
3. se não há tick recente — ou se o estado vem 503, porque a última varredura
   falhou — chama `/api/tick` e volta a ler o estado, falhando o run se ainda
   estiver doente.

Nunca toca no healthchecks: o alarme tem de continuar a ser um sinal só. Se o
agendamento do GitHub parar, o backup mantém a app a varrer mas o check fica
**Down** — é isso que te diz que a via primária morreu.

`/api/tick` aguenta chamadas a mais: `sweepIfDue` escreve o claim antes de
varrer (duas invocações nunca varrem ao mesmo tempo) e a janela do scheduler é de
50 segundos, por isso um backup atrasado não duplica trabalho.

### Via verdadeiramente externa (opcional)

O backup acima vive no mesmo GitHub, por isso partilha a infraestrutura que
falhou. Para independência real, um cron HTTP externo a apontar ao endpoint
público chega — qualquer serviço que faça `GET` a uma URL de 5 em 5 minutos,
por exemplo o cron-job.org (gratuito, mínimo de 1 minuto):

- **URL**: `https://betbet-1hilb9.freebuff.site/api/tick?source=cron`
- **Método**: `GET`
- **Cabeçalho**: `X-Cron-Token: <valor de CRON_TOKEN>` (também aceita
  `Authorization: Bearer <valor>`)
- **Intervalo**: 5 minutos

O cron externo tem segredo próprio, `CRON_TOKEN`. Foi separado do `TICK_TOKEN`
para rodar um não obrigar a mexer no outro. Sem o cabeçalho a rota responde
`401` e não varre nada. Só o `CRON_TOKEN` abre este caminho: nem o `TICK_TOKEN`
nem o `ADMIN_TOKEN` servem aqui, e sem `CRON_TOKEN` a rota fica fechada. A
chamada é idempotente: o cron externo só
avança `lastCronAt`, que nunca limpa o sinal do GitHub.

O caminho sem `?source=cron` (o agendamento do GitHub: `tick.yml`, o seu
backup e um dispatch manual) **nunca foi público**: exige o cabeçalho
`X-Admin-Token` (ou `Authorization: Bearer …`) com o valor do segredo
`TICK_TOKEN` do Worker (com fallback para `ADMIN_TOKEN` quando `TICK_TOKEN`
não existir, por compatibilidade). Sem ele responde `401` e não mexe no ping
primário,
para que ninguém que leia o repositório público consiga cegar o watchdog nem
queimar quota com pedidos anónimos. Os dois workflows enviam-no via
`secrets.TICK_TOKEN`. O segredo `ADMIN_TOKEN` continua a ser usado pelo painel
`/admin` e pelas rotas administrativas.

O `CRON_TOKEN` guarda-se em **Sites → Secrets**, no site BetBet (o mesmo sítio
onde está o `TICK_TOKEN`), com um valor aleatório de `openssl rand -hex 32`.
Nunca vai para um ficheiro nem para o repositório.

Como testar depois de o guardar:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H "X-Cron-Token: $CRON_TOKEN" \
  'https://betbet-1hilb9.freebuff.site/api/tick?source=cron'
# 200 com o token certo, 401 sem ele
```

No cron-job.org, no job que chama esta URL:

1. abre o job e a secção **Advanced**;
2. em **Custom headers** acrescenta `X-Cron-Token` com o valor de
   `CRON_TOKEN` (o cron-job.org aceita cabeçalhos arbitrários; só ignora
   `User-Agent` e `Connection`);
3. em **Test run**, confirma um `200` e a linha `"source":"cron"` na resposta;
4. o timeout máximo é de 30 s e a varredura leva cerca de 12 s — deixa o limite
   do job em 60 s, mas conta com os 30 s do serviço.

O `?source=cron` não é decorativo: o ping fica gravado numa linha própria
(`scheduler-cron`) e `/api/scheduler/status` separa três sinais, com janelas
diferentes de propósito:

- `stale` / `sweepStale` — **a feed**: nenhuma varredura, e nenhum ping que a
  peça, nos últimos **20 minutos**. É este o sinal que manda no código HTTP e no
  alarme, porque é a única falha que um jogador sente.
- `lastSchedulerAt` / `schedulerAgeMs` / `schedulerStale` — o agendamento do
  **GitHub** (`tick.yml`, o seu backup, ou um dispatch manual), com janela de
  **3 horas**.
- `lastCronAt` / `cronAgeMs` / `cronStale` — o **cron externo**, com janela de
  **15 minutos**, porque ele cumpre os 5 minutos.

A separação evita dois erros opostos. Se tudo fosse uma janela de 15 minutos, o
GitHub a 70 min pintava o alarme de vermelho todos os dias. Se o cron externo
contasse como GitHub, o `schedulerStale` ficaria verde com o GitHub morto. Assim,
o cron externo mantém `stale` verde porque varre de facto, e o silêncio do
GitHub continua legível em `schedulerStale` — que o `Scheduler watchdog` lê do
corpo da resposta, não do código HTTP.

Duas regras:

- **Não** apontes este cron ao Ping URL do healthchecks: o monitor mede o
  agendamento do GitHub, e um ping externo esconderia exactamente a falha que
  ele existe para apanhar.
- Se quiseres alerta do lado externo, cria um segundo job para
  `https://betbet-1hilb9.freebuff.site/api/scheduler/status` e trata `503` como
  falha. Esse `503` quer dizer feed parada: nada varreu em 20 minutos, ou a
  última varredura falhou. O cron-job.org só olha ao código HTTP, por isso não
  consegue ler `schedulerStale`; para o silêncio do GitHub serve o
  `Scheduler watchdog` e o healthchecks.

O `worker/index.js` já exporta `scheduled`, o handler de Cron Triggers do
Cloudflare, para o dia em que o Worker corra num host que aceite `triggers` (o
manifesto do Sites rejeita esse campo). Aí esta secção deixa de ser necessária.

## 6. O que o GitHub entrega, medido

O `Tick` pede uma execução de 5 em 5 minutos. O GitHub não as entrega. Medição
feita a 10 de dezembro de 2026, pela API do GitHub, sobre as execuções
`schedule` guardadas (6 a 10 de dezembro):

| Workflow | Cron pedido | Intervalo médio | Menor | Maior | Por dia |
|---|---|---|---|---|---|
| `tick.yml` | 5 min | 70 min | 38 min | 130 min | ~22 |
| `tick-backup.yml` | 5 min | 89 min | 56 min | 142 min | ~9 |
| `scheduler-watch.yml` | 10 min | 78 min | 50 min | 137 min | ~12 |

Esperado para o `Tick`: 288 execuções por dia. Corre 22 — cerca de 8%. Os runs
que correm ficam 0 a 3 minutos fora do slot previsto, e os restantes não
aparecem no histórico: o GitHub descarta o slot, não o atrasa. Os três workflows
sofrem o mesmo, por isso não é defeito de um ficheiro.

Foi esta medição que fixou as janelas:

- **3 horas** para `schedulerStale`, acima do pior intervalo (130 min).
- **1 hora** de período e **2 horas** de tolerância no healthchecks: 3 horas sem
  ping antes do alarme, o mesmo limite, num só sítio.
- **20 minutos** para `stale`, porque o cron externo varre de 5 em 5 minutos e
  um feed sem varredura já se nota.
- **15 minutos** para `cronStale`, igual ao ritmo do cron externo.

Com isto, uma paragem real continua a aparecer:

- **O site ou a feed param** (nem GitHub nem cron externo varrem): `stale` fica
  verdadeiro e `/api/scheduler/status` responde `503` ao fim de 20 minutos. O
  `Scheduler watchdog` e o `tick.yml` falham, e o healthchecks fica sem ping.
- **Só o GitHub para**: `stale` continua falso, porque o cron externo varre.
  `schedulerStale` fica verdadeiro ao fim de 3 horas, o `Scheduler watchdog`
  falha e o healthchecks dispara. Nada disto fica escondido atrás do cron
  externo.
- **Só o cron externo para**: `cronStale` fica verdadeiro ao fim de 15 minutos e
  o painel avisa. A feed continua coberta pelo GitHub, quando ele corre.

O que fica mais lento por desenho: uma paragem só do GitHub leva até 3 horas a
alarmar. Com runs a 70 minutos, uma janela mais curta alarmava em falso todos os
dias, e um alarme que mente deixa de ser lido. A cobertura de 5 minutos é do cron
externo, não do GitHub.
