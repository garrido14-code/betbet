/**
 * PT/EN language for the public promotion page.
 *
 * The saved choice uses the same localStorage key as the app, so the language
 * follows the player from the page to the app. With no saved choice, the
 * browser language decides and Portuguese is the fallback.
 */
(() => {
  const STORAGE_KEY = 'betbet.lang.v1';

  const STRINGS = {
    'meta.title': {
      pt: 'BetBet — apostas simuladas entre amigos',
      en: 'BetBet — simulated bets among friends',
    },
    'meta.description': {
      pt: 'BetBet é um simulador de apostas entre amigos: 100 pontos iniciais, odds reais, bilhetes simples e múltiplas, cash out e ranking por divisões. Grátis, sem dinheiro real.',
      en: 'BetBet is a betting simulator among friends: 100 starting points, real odds, single and multiple slips, cash out and leaderboards by division. Free, with no real money.',
    },

    // Header
    'nav.home': { pt: 'BetBet — início', en: 'BetBet — home' },
    'nav.tag': { pt: 'Apostas simuladas entre amigos', en: 'Simulated bets among friends' },
    'nav.sections': { pt: 'Secções', en: 'Sections' },
    'nav.how': { pt: 'Como funciona', en: 'How it works' },
    'nav.screens': { pt: 'Ecrãs', en: 'Screens' },
    'nav.faq': { pt: 'Perguntas', en: 'FAQ' },
    'nav.play': { pt: 'Jogar agora', en: 'Play now' },
    'nav.language': { pt: 'Idioma', en: 'Language' },

    // Hero
    'hero.kicker': {
      pt: 'Liga de apostas simuladas entre amigos',
      en: 'Simulated betting league among friends',
    },
    'hero.title': {
      pt: 'Apostas a sério.<br /><span class="accent">Dinheiro nenhum.</span>',
      en: 'Serious betting.<br /><span class="accent">No real money.</span>',
    },
    'hero.lead': {
      pt: 'O BetBet é um simulador de apostas entre amigos. Começas com <b>100 pontos</b>, apostas em jogos reais com odds reais e sobes no ranking à custa do teu XP. Sem dinheiro real, sem risco real.',
      en: 'BetBet is a betting simulator among friends. You start with <b>100 points</b>, bet on real matches with real odds and climb the leaderboard with your XP. No real money, no real risk.',
    },
    'hero.try': { pt: 'Experimentar agora', en: 'Try it now' },
    'hero.downloadApk': { pt: 'Descarregar APK', en: 'Download APK' },
    'hero.free': { pt: 'Grátis', en: 'Free' },
    'hero.platforms': { pt: 'Android, iPhone e browser', en: 'Android, iPhone and browser' },
    'hero.simulated': { pt: 'Pontos simulados', en: 'Simulated points' },
    'hero.imageAlt': {
      pt: 'Ecrã de jogos do BetBet com cartões de jogos, equipas e odds',
      en: 'BetBet matches screen with match cards, teams and odds',
    },
    'stats.aria': { pt: 'Números do BetBet', en: 'BetBet numbers' },
    'stats.points': {
      pt: 'Pontos iniciais para cada jogador',
      en: 'Starting points for each player',
    },
    'stats.markets': {
      pt: 'Mercados por jogo, com odds reais',
      en: 'Markets per match, with real odds',
    },
    'stats.types': {
      pt: 'Tipos de aposta: simples e múltipla',
      en: 'Bet types: single and multiple',
    },
    'stats.divisions': {
      pt: 'Divisões no ranking da liga',
      en: 'Divisions in the league leaderboard',
    },

    // How it works
    'how.title': {
      pt: 'Quatro passos e já estás na liga.',
      en: 'Four steps and you are in the league.',
    },
    'how.sub': {
      pt: 'A app mostra jogos reais de várias ligas, incluindo ao vivo. Tu escolhes as odds, montas o bilhete e vês o resultado quando o jogo acabar.',
      en: 'The app shows real matches from several leagues, including live ones. You pick the odds, build your slip and see the result when the match ends.',
    },
    'step1.title': { pt: 'Cria a tua conta', en: 'Create your account' },
    'step1.body': {
      pt: 'Nome, nickname e PIN. Sem email e sem cartão. A banca e o histórico ficam guardados no servidor e entram em qualquer telemóvel.',
      en: 'Name, nickname and PIN. No email and no card. Your bankroll and history are saved on the server and work on any phone.',
    },
    'step2.title': { pt: 'Escolhe jogos e odds', en: 'Pick matches and odds' },
    'step2.body': {
      pt: 'Jogos de hoje, amanhã e seguintes, além dos que estão a decorrer. Cada cartão mostra odds de vitória, empate, total de golos e mais.',
      en: 'Today’s matches, tomorrow’s and later, plus the ones in play. Each card shows odds for win, draw, total goals and more.',
    },
    'step3.title': { pt: 'Monte o bilhete', en: 'Build your slip' },
    'step3.body': {
      pt: 'Joga uma aposta <b>simples</b> ou junta vários jogos numa <b>múltipla</b>. Define os pontos que queres arriscar e confirma. As odds ficam bloqueadas nesse momento.',
      en: 'Place a <b>single</b> bet or combine several matches in a <b>multiple</b>. Set the points you want to risk and confirm. The odds are locked at that moment.',
    },
    'step4.title': { pt: 'Ganha XP e sobe', en: 'Earn XP and climb' },
    'step4.body': {
      pt: 'Quando o jogo termina, o bilhete fecha e o XP vai para o ranking. Podes também fechar um bilhete antes do fim com <b>cash out</b>.',
      en: 'When the match ends, the slip closes and the XP goes to the leaderboard. You can also close a slip before the end with <b>cash out</b>.',
    },
    'xp.title': { pt: 'O XP é que manda no ranking.', en: 'XP decides the leaderboard.' },
    'xp.body': {
      pt: 'O XP não é a tua banca: é o lucro dos bilhetes fechados dividido por 10. Sobe quem soma mais XP. O ranking tem divisões, é semanal e há descidas para quem fica inativo.',
      en: 'XP is not your bankroll: it is the profit of closed slips divided by 10. Whoever earns the most XP climbs. The leaderboard has divisions, resets weekly and inactive players go down.',
    },
    'xp.rulesAria': { pt: 'Regras de XP', en: 'XP rules' },
    'xp.won': { pt: 'Bilhete ganho', en: 'Won slip' },
    'xp.wonFormula': { pt: '(prémio − aposta) ÷ 10', en: '(payout − stake) ÷ 10' },
    'xp.lost': { pt: 'Bilhete perdido', en: 'Lost slip' },
    'xp.lostFormula': { pt: '− (aposta ÷ 10)', en: '− (stake ÷ 10)' },
    'xp.void': { pt: 'Bilhete anulado', en: 'Void slip' },
    'xp.voidFormula': { pt: '0 XP (não conta)', en: '0 XP (does not count)' },
    'xp.none': { pt: 'Sem bilhetes fechados', en: 'No settled slips' },
    'xp.noneFormula': { pt: 'fica na divisão', en: 'stays in the division' },
    'feat.live.title': { pt: 'Odds ao vivo', en: 'Live odds' },
    'feat.live.body': {
      pt: 'Recalculam a cada 30 segundos com o resultado e o minuto de jogo.',
      en: 'Recalculated every 30 seconds with the score and match minute.',
    },
    'feat.cashout.body': {
      pt: 'Fecha uma aposta antes do fim do jogo e recebe logo o valor calculado.',
      en: 'Close a bet before the match ends and get the calculated value right away.',
    },
    'feat.room.title': { pt: 'Sala de amigos', en: 'Friends room' },
    'feat.room.body': {
      pt: 'Conversa com os outros jogadores e vê quem tem apostas em aberto em cada jogo.',
      en: 'Chat with other players and see who has open bets on each match.',
    },
    'feat.divisions.title': { pt: 'Divisões e troféus', en: 'Divisions and trophies' },
    'feat.divisions.body': {
      pt: 'Semanal, mensal e geral. Ganha XP para subir de divisão.',
      en: 'Weekly, monthly and overall. Earn XP to move up a division.',
    },
    'feat.alerts.title': { pt: 'Alertas', en: 'Alerts' },
    'feat.alerts.body': {
      pt: 'Recebe aviso quando há golo num jogo em que apostaste.',
      en: 'Get a notice when there is a goal in a match you bet on.',
    },
    'feat.missions.title': { pt: 'Missões diárias', en: 'Daily missions' },
    'feat.missions.body': {
      pt: 'Desafios simples que te dão pontos extra para a banca.',
      en: 'Simple challenges that give you extra points for your bankroll.',
    },

    // Screens
    'screens.kicker': { pt: 'Por dentro da app', en: 'Inside the app' },
    'screens.title': { pt: 'Ecrãs reais do BetBet.', en: 'Real BetBet screens.' },
    'screens.sub': {
      pt: 'A mesma app no telemóvel, pronta para instalar no ecrã de início.',
      en: 'The same app on your phone, ready to install on your home screen.',
    },
    'shot.entry.alt': {
      pt: 'Ecrã de entrada do BetBet com criar conta e entrar',
      en: 'BetBet sign-in screen with create account and log in',
    },
    'shot.entry.title': { pt: 'Entrada', en: 'Sign in' },
    'shot.entry.body': {
      pt: 'Cria conta em segundos. O nickname e o PIN dão-te acesso em qualquer aparelho.',
      en: 'Create an account in seconds. Your nickname and PIN give you access on any device.',
    },
    'shot.matches.alt': {
      pt: 'Lista de jogos do BetBet com odds',
      en: 'BetBet match list with odds',
    },
    'shot.matches.title': { pt: 'Jogos e odds', en: 'Matches and odds' },
    'shot.matches.body': {
      pt: 'Jogos reais, ao vivo ou futuros, com as principais odds à vista em cada cartão.',
      en: 'Real matches, live or upcoming, with the main odds visible on every card.',
    },
    'shot.slip.alt': {
      pt: 'Bilhete do BetBet com aposta simples, valor e retorno potencial',
      en: 'BetBet slip with a single bet, stake and potential return',
    },
    'shot.slip.title': { pt: 'Bilhete', en: 'Slip' },
    'shot.slip.body': {
      pt: 'Escolhe simples ou múltipla, define os pontos e vê logo o retorno e o XP em jogo.',
      en: 'Choose single or multiple, set the points and see the return and XP at stake.',
    },
    'shot.ranking.alt': {
      pt: 'Ranking do BetBet com divisões, jogadores e XP semanal',
      en: 'BetBet leaderboard with divisions, players and weekly XP',
    },
    'shot.ranking.title': { pt: 'Ranking', en: 'Leaderboard' },
    'shot.ranking.body': {
      pt: 'Compara-te com os amigos, sobe de divisão e acompanha o XP semanal, mensal e geral.',
      en: 'Compare yourself with friends, move up a division and follow weekly, monthly and overall XP.',
    },

    // Android
    'android.kicker': { pt: 'Instalar no Android', en: 'Install on Android' },
    'android.title': {
      pt: 'Duas formas. Escolhe a que preferes.',
      en: 'Two ways. Pick your favourite.',
    },
    'android.sub': {
      pt: 'Podes instalar diretamente pelo browser ou descarregar o ficheiro APK do BetBet.',
      en: 'You can install directly from the browser or download the BetBet APK file.',
    },
    'android.chrome.pill': { pt: 'Recomendado', en: 'Recommended' },
    'android.chrome.title': {
      pt: 'Pelo Chrome, sem descarregar nada',
      en: 'Through Chrome, with no download',
    },
    'android.chrome.body': {
      pt: 'O BetBet é uma app web instalável. O Chrome coloca o ícone no ecrã de início e abre-a em ecrã inteiro, como uma app normal.',
      en: 'BetBet is an installable web app. Chrome puts the icon on your home screen and opens it full screen, like a normal app.',
    },
    'android.chrome.step1': {
      pt: 'Abre <b>betbet-1hilb9.freebuff.site</b> no Chrome do telemóvel.',
      en: 'Open <b>betbet-1hilb9.freebuff.site</b> in Chrome on your phone.',
    },
    'android.chrome.step2': {
      pt: 'Toca no menu <b>&#8942;</b> (três pontos, canto superior direito).',
      en: 'Tap the menu <b>&#8942;</b> (three dots, top right).',
    },
    'android.chrome.step3': {
      pt: 'Escolhe <b>“Adicionar ao ecrã principal”</b> ou <b>“Instalar aplicação”</b>.',
      en: 'Choose <b>“Add to home screen”</b> or <b>“Install app”</b>.',
    },
    'android.chrome.step4': {
      pt: 'Confirma em <b>“Instalar”</b> ou <b>“Adicionar”</b>. O ícone do BetBet aparece no ecrã de início.',
      en: 'Confirm with <b>“Install”</b> or <b>“Add”</b>. The BetBet icon appears on your home screen.',
    },
    'android.apk.pill': { pt: 'Ficheiro APK · v2.6', en: 'APK file · v2.6' },
    'android.apk.title': { pt: 'Instalar o APK', en: 'Install the APK' },
    'android.apk.body': {
      pt: 'Descarrega o ficheiro e instala-o no Android. O APK abre a mesma app, ligada à tua conta e ao ranking.',
      en: 'Download the file and install it on Android. The APK opens the same app, linked to your account and the leaderboard.',
    },
    'android.apk.download': {
      pt: 'Descarregar BetBet-2.6.apk',
      en: 'Download BetBet-2.6.apk',
    },
    'android.apk.step1': {
      pt: 'Toca em <b>“Descarregar BetBet-2.6.apk”</b> e espera que o download termine.',
      en: 'Tap <b>“Download BetBet-2.6.apk”</b> and wait for the download to finish.',
    },
    'android.apk.step2': {
      pt: 'Abre o ficheiro na <b>barra de notificações</b> ou na pasta <b>Downloads</b>.',
      en: 'Open the file from the <b>notification bar</b> or the <b>Downloads</b> folder.',
    },
    'android.apk.step3': {
      pt: 'Se o Android pedir, permite <b>“Instalar apps desconhecidas”</b> para o Chrome ou para a app Ficheiros.',
      en: 'If Android asks, allow <b>“Install unknown apps”</b> for Chrome or the Files app.',
    },
    'android.apk.step4': {
      pt: 'Toca em <b>“Instalar”</b>, espera e depois em <b>“Abrir”</b>.',
      en: 'Tap <b>“Install”</b>, wait, then tap <b>“Open”</b>.',
    },
    'android.apk.warn': {
      pt: '<b>Atenção:</b> este APK não vem da Play Store. O Android pode mostrar um aviso de segurança; confirma que o ficheiro é o BetBet-2.6.apk antes de instalar.',
      en: '<b>Warning:</b> this APK does not come from the Play Store. Android may show a security warning; make sure the file is BetBet-2.6.apk before installing.',
    },

    // iPhone
    'iphone.kicker': { pt: 'Instalar no iPhone', en: 'Install on iPhone' },
    'iphone.title': { pt: 'No iPhone, usa o Safari.', en: 'On iPhone, use Safari.' },
    'iphone.lead': {
      pt: 'O ficheiro APK só funciona no Android. No iPhone e no iPad, a app instala-se diretamente pelo Safari, como um ícone no ecrã de início.',
      en: 'The APK file only works on Android. On iPhone and iPad, install the app directly from Safari as a home screen icon.',
    },
    'iphone.step1': {
      pt: 'Abre este site no <b>Safari</b> do iPhone e toca em <b>“Abrir o BetBet”</b>.',
      en: 'Open this site in <b>Safari</b> on your iPhone and tap <b>“Open BetBet”</b>.',
    },
    'iphone.step2': {
      pt: 'Na barra do Safari, toca no botão <b>Partilhar</b> (quadrado com uma seta para cima).',
      en: 'In the Safari bar, tap the <b>Share</b> button (square with an arrow pointing up).',
    },
    'iphone.step3': {
      pt: 'Desliza e escolhe <b>“Adicionar ao Ecrã de Início”</b>.',
      en: 'Scroll and choose <b>“Add to Home Screen”</b>.',
    },
    'iphone.step4': {
      pt: 'Toca em <b>“Adicionar”</b>. O ícone do BetBet fica no ecrã de início.',
      en: 'Tap <b>“Add”</b>. The BetBet icon stays on your home screen.',
    },
    'iphone.tip': {
      pt: '<b>Dica:</b> usa o Safari e não o Chrome do iPhone. A opção “Adicionar ao Ecrã de Início” funciona melhor no Safari.',
      en: '<b>Tip:</b> use Safari, not Chrome on iPhone. “Add to Home Screen” works better in Safari.',
    },
    'iphone.imageAlt': {
      pt: 'Ecrã de entrada do BetBet no iPhone',
      en: 'BetBet sign-in screen on iPhone',
    },

    // FAQ
    'faq.kicker': { pt: 'Perguntas frequentes', en: 'Frequently asked questions' },
    'faq.title': { pt: 'Antes de entrares.', en: 'Before you start.' },
    'faq.q1': { pt: 'O BetBet é grátis?', en: 'Is BetBet free?' },
    'faq.a1': {
      pt: 'Sim. A app é gratuita e todos os jogadores começam com 100 pontos simulados. Não há subscrições nem compras.',
      en: 'Yes. The app is free and every player starts with 100 simulated points. There are no subscriptions or purchases.',
    },
    'faq.q2': { pt: 'Posso ganhar dinheiro real?', en: 'Can I win real money?' },
    'faq.a2': {
      pt: 'Não. O BetBet é um simulador entre amigos. Os pontos não valem dinheiro e não há prémios em dinheiro.',
      en: 'No. BetBet is a simulator among friends. Points have no cash value and there are no cash prizes.',
    },
    'faq.q3': { pt: 'O que é o XP?', en: 'What is XP?' },
    'faq.a3': {
      pt: 'É a pontuação do ranking. Cada bilhete fechado dá XP igual ao lucro dividido por 10. Se perder, desconta a aposta dividida por 10. Bilhetes anulados não contam.',
      en: 'It is the leaderboard score. Each settled slip gives XP equal to the profit divided by 10. If it loses, it deducts the stake divided by 10. Void slips do not count.',
    },
    'faq.q4': { pt: 'O que é o cash out?', en: 'What is cash out?' },
    'faq.a4': {
      pt: 'É fechar uma aposta antes do jogo acabar. A app calcula o valor naquele momento com base nas odds atuais e no que falta do jogo.',
      en: 'It means closing a bet before the match ends. The app calculates the value at that moment from the current odds and the time left in the match.',
    },
    'faq.q5': { pt: 'Preciso de instalar a app?', en: 'Do I need to install the app?' },
    'faq.a5': {
      pt: 'Não. Funciona em qualquer browser moderno. Se quiseres o ícone no ecrã de início, instala pelo Chrome (Android) ou pelo Safari (iPhone). No Android também podes usar o APK.',
      en: 'No. It works in any modern browser. If you want the icon on your home screen, install it from Chrome (Android) or Safari (iPhone). On Android you can also use the APK.',
    },
    'faq.q6': { pt: 'Posso jogar em vários telemóveis?', en: 'Can I play on several phones?' },
    'faq.a6': {
      pt: 'Sim. A conta fica no servidor. Entra com o mesmo nickname e PIN em qualquer telemóvel e a banca continua igual.',
      en: 'Yes. The account stays on the server. Log in with the same nickname and PIN on any phone and your bankroll stays the same.',
    },

    // Final CTA
    'cta.kicker': { pt: 'Pronto para jogar?', en: 'Ready to play?' },
    'cta.title': {
      pt: 'Entra na liga. Começas com 100 pontos.',
      en: 'Join the league. You start with 100 points.',
    },
    'cta.body': {
      pt: 'Sem registo complicado, sem dinheiro real. Só jogos reais, odds reais e amigos no ranking.',
      en: 'No complicated sign-up, no real money. Just real matches, real odds and friends on the leaderboard.',
    },
    'cta.openApp': { pt: 'Abrir o BetBet', en: 'Open BetBet' },
    'cta.downloadApk': { pt: 'Descarregar APK (Android)', en: 'Download APK (Android)' },

    // Footer
    'footer.legal': {
      pt: 'BetBet é um simulador de apostas entre amigos. Não há dinheiro real, depósitos, levantamentos ou prémios. Reservado a maiores de 18 anos. Joga por diversão.',
      en: 'BetBet is a betting simulator among friends. There is no real money, no deposits, no withdrawals and no prizes. For people aged 18 and over. Play for fun.',
    },
    'footer.openApp': { pt: 'Abrir a app', en: 'Open the app' },
    'footer.apk': { pt: 'APK Android (v2.6)', en: 'Android APK (v2.6)' },

    // Share post
    'share.button': { pt: 'Criar post', en: 'Create post' },
    'share.openAria': {
      pt: 'Criar post para as redes sociais',
      en: 'Create a social media post',
    },
    'share.close': { pt: 'Fechar', en: 'Close' },
    'share.kicker': { pt: 'Partilha o BetBet', en: 'Share BetBet' },
    'share.title': {
      pt: 'Cria um post para as redes sociais.',
      en: 'Create a post for social media.',
    },
    'share.sub': {
      pt: 'O banner já leva o nome, a mensagem e o link. Escolhe a rede social ou descarrega o banner.',
      en: 'The banner already has the name, the message and the link. Choose a network or download the banner.',
    },
    'share.bannerAlt': {
      pt: 'Banner do BetBet com o link da página de divulgação',
      en: 'BetBet banner with the promo page link',
    },
    'share.captionLabel': { pt: 'Texto do post', en: 'Post text' },
    'share.copy': { pt: 'Copiar texto e link', en: 'Copy text and link' },
    'share.copied': { pt: 'Texto e link copiados.', en: 'Text and link copied.' },
    'share.copyFail': {
      pt: 'Não foi possível copiar. Seleciona o texto e copia à mão.',
      en: 'Could not copy. Select the text and copy it by hand.',
    },
    'share.native': { pt: 'Partilhar', en: 'Share' },
    'share.shared': { pt: 'Partilhado.', en: 'Shared.' },
    'share.shareFail': {
      pt: 'Não foi possível abrir a partilha. Usa uma das redes ou copia o texto.',
      en: 'Could not open sharing. Use one of the networks or copy the text.',
    },
    'share.netsLabel': { pt: 'Redes sociais', en: 'Social networks' },
    'share.download': { pt: 'Descarregar banner (PNG)', en: 'Download banner (PNG)' },
    'share.downloaded': { pt: 'Banner descarregado.', en: 'Banner downloaded.' },
    'share.downloadFail': {
      pt: 'Não foi possível gerar o banner.',
      en: 'Could not generate the banner.',
    },
    'share.note': {
      pt: 'No Instagram, descarrega o banner e cola o texto copiado.',
      en: 'On Instagram, download the banner and paste the copied text.',
    },
    'share.text': {
      pt: 'O BetBet é um simulador de apostas entre amigos: 100 pontos, odds reais e ranking por divisões. Sem dinheiro real. Experimenta:',
      en: 'BetBet is a betting simulator among friends: 100 points, real odds and leaderboards by division. No real money. Try it:',
    },
    'share.banner.kicker': {
      pt: 'LIGA DE APOSTAS SIMULADAS ENTRE AMIGOS',
      en: 'SIMULATED BETTING LEAGUE AMONG FRIENDS',
    },
    'share.banner.line1': { pt: 'Apostas a sério.', en: 'Serious betting.' },
    'share.banner.line2': { pt: 'Dinheiro nenhum.', en: 'No real money.' },
    'share.banner.sub': {
      pt: '100 pontos, odds reais e ranking por divisões. Grátis.',
      en: '100 points, real odds and leaderboards by division. Free.',
    },
  };

  let lang = (() => {
    try {
      const value = localStorage.getItem(STORAGE_KEY);
      if (value === 'pt' || value === 'en') return value;
    } catch {
      /* storage may be unavailable */
    }
    return String(navigator.language || '').toLowerCase().startsWith('en') ? 'en' : 'pt';
  })();

  const text = (key) => STRINGS[key]?.[lang] ?? key;

  const apply = (next) => {
    lang = next;
    document.documentElement.lang = lang === 'pt' ? 'pt-PT' : 'en';
    document.title = text('meta.title');
    document.querySelector('meta[name="description"]')?.setAttribute('content', text('meta.description'));
    document.querySelector('meta[property="og:title"]')?.setAttribute('content', text('meta.title'));
    document.querySelector('meta[property="og:description"]')?.setAttribute('content', text('meta.description'));
    document.querySelector('meta[name="twitter:title"]')?.setAttribute('content', text('meta.title'));
    document.querySelector('meta[name="twitter:description"]')?.setAttribute('content', text('meta.description'));

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = text(el.getAttribute('data-i18n'));
    });
    document.querySelectorAll('[data-i18n-html]').forEach((el) => {
      el.innerHTML = text(el.getAttribute('data-i18n-html'));
    });
    document.querySelectorAll('[data-i18n-alt]').forEach((el) => {
      el.setAttribute('alt', text(el.getAttribute('data-i18n-alt')));
    });
    document.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
      el.setAttribute('aria-label', text(el.getAttribute('data-i18n-aria-label')));
    });
    document.querySelectorAll('[data-lang]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.getAttribute('data-lang') === lang));
    });

    document.dispatchEvent(new CustomEvent('divulgar:lang', { detail: lang }));
  };

  window.BetBetI18n = { text };

  document.querySelectorAll('[data-lang]').forEach((btn) => {
    btn.addEventListener('click', () => {
      try {
        localStorage.setItem(STORAGE_KEY, btn.getAttribute('data-lang'));
      } catch {
        /* the page still switches for this visit */
      }
      apply(btn.getAttribute('data-lang'));
    });
  });

  apply(lang);
})();
