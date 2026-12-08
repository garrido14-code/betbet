# Dead-man's switch do scheduler

O `.github/workflows/tick.yml` corre a cada 5 minutos e é o scheduler do BetBet.
Além de chamar `/api/tick`, ele fala com um monitor externo (healthchecks.io):
um ping `/start` no início e um ping de sucesso (ou `/fail`) no fim. Se o
agendamento parar ou uma execução ficar pendurada, não chega ping nenhum e o
monitor avisa por email.

Enquanto o segredo `HEARTBEAT_PING_URL` não existir, os dois passos do heartbeat
falham de propósito (`::error::` + `exit 1`): todos os ticks ficam vermelhos, para
o monitor desarmado ser visível em vez de silencioso. Assim que o segredo estiver
definido, os ticks voltam a verde.

Enquanto o monitor não estiver armado, a única forma de seres avisado é o email
de falha do próprio GitHub Actions: liga-o primeiro, na secção 3.

## 1. Criar o check no healthchecks.io

1. Abre <https://healthchecks.io/> e cria a conta (registo por email; chega um
   email com um link de entrada, sem password).
2. No painel, escolhe **Add Check** (ou **+ New Check**).
3. Preenche:
   - **Name**: `BetBet scheduler`
   - **Period**: `5 minutes` (o cron do tick é de 5 em 5 minutos)
   - **Grace Time**: `15 minutes` (tolera atrasos do GitHub; ~20 min sem ping
     antes de alarmar)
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
   - `Fail when the last sweep failed or the scheduler is stale`
   - `Report the run to the dead-man's switch`
3. No healthchecks.io, o check `BetBet scheduler` deve passar a **Up** e mostrar
   os pings recebidos.
4. Para testar o alarme sem estragar nada, usa o botão **Pause** do check e
   dispara um tick: o ping de sucesso não deve chegar e, ao fim da grace time,
   o monitor deve avisar. Retoma o check a seguir.

Se um tick ficar vermelho com `HEARTBEAT_PING_URL is not set`, o segredo não
existe ou tem outro nome — repete o passo 2. Se ficar vermelho com
`::warning::start ping failed` ou `::warning::failure ping failed`, o segredo
existe mas o Ping URL está errado.
