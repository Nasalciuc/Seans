import type { PluralForms } from '@/shared/lib/text';

/**
 * Every sentence of the interface. `{name}` is filled in by `fill`; plural forms follow the
 * rules of the language, so Romanian has three and Russian four.
 *
 * `client` is sent to the browser. The rest stays on the server.
 */
const forms = (value: PluralForms) => value;

export const ro = {
  site: {
    description: 'Programul premierelor, catalogul și notele filmelor.',
    skip: 'Sari la conținut',
  },

  nav: { main: 'Principal', programme: 'Program', films: 'Filme', top: 'Top' },

  home: {
    title: 'Programul filmelor',
    tonight: 'Astă-seară, {weekday}, {date}',
    laterToday: 'Azi, {weekday}, {date}',
    tomorrow: 'Mâine, {weekday}, {date}',
    later: '{weekday}, {date}',
    about: 'Despre film',
    premiere: 'Premieră',
    day: 'Ziua',
    hour: 'Ora',
    seat: 'Locul',
    yourSeat: 'al tău, de acasă',
    directedBy: 'Un film de {name}',
    week: 'Programul săptămânii',
    clock: 'Orele sunt ale Chișinăului.',
    today: 'Azi',
    nothing: 'Pauză',
    fromCatalogue: 'Din catalog',
    whole: 'Tot catalogul',
    quiet: 'Nicio premieră programată',
    quietText: 'Până apare următoarea, iată ce le-a plăcut cel mai mult celor care au votat.',
  },

  films: {
    title: 'Filme',
    description: 'Toate filmele și serialele, pe genuri.',
    genreTitle: 'Filme: {genre}',
    all: 'Toate',
    genres: 'Genuri',
  },

  top: {
    title: 'Top 50',
    description: 'Filmele cel mai bine notate.',
    how: 'Ordinea ține cont și de numărul de voturi: trei note de 10 nu ajung pentru locul întâi.',
  },

  film: {
    director: forms({ one: 'Regia', few: 'Regia', other: 'Regia' }),
    cast: 'Distribuția',
    as: 'în rolul {name}',
    original: 'Titlu original: {title}',
    releases: 'Apare {date}, la {time}.',
    opensLater: 'Notele și recenziile se deschid după premieră.',
    wholeFilm: 'Filmul întreg',
    trailer: 'Trailerul',
    openLicence:
      'Film cu licență deschisă (CC BY), © Blender Foundation. Îl poți vedea și distribui liber.',
    external: 'Pe {source}: {value}, voturi: {votes}',
    reviews: 'Recenzii',
    series: 'serial',
  },

  search: { title: 'Căutare' },
  login: { title: 'Intră în cont', description: 'Intri cu un cod primit pe email.' },
  account: { title: 'Contul tău' },
  watchlist: { title: 'Vreau să văd' },

  footer: {
    demo: 'Seans e un proiect demonstrativ. Filmele fără licență deschisă sunt inventate.',
    open: 'Filmele cu licență deschisă: © Blender Foundation, studio.blender.org, CC BY.',
    tmdb: 'Acest produs folosește API-ul TMDB, dar nu este aprobat sau certificat de TMDB.',
  },

  client: {
    votes: forms({ one: '{n} vot', few: '{n} voturi', other: '{n} de voturi' }),
    noVotes: 'Niciun vot încă',

    header: {
      search: 'Caută un film',
      lightsOff: 'Stinge lumina',
      lightsOn: 'Aprinde lumina',
      login: 'Intră în cont',
      account: 'Contul tău',
      list: 'Vreau să văd',
      language: 'Русская версия',
    },

    countdown: {
      startsIn: 'Începe în',
      inDays: forms({ one: 'Peste {n} zi', few: 'Peste {n} zile', other: 'Peste {n} de zile' }),
      now: 'A apărut chiar acum',
      minutesLeft: forms({
        one: 'Mai e un minut',
        few: 'Mai sunt {n} minute',
        other: 'Mai sunt {n} de minute',
      }),
      hours: 'ore',
      minutes: 'minute',
      seconds: 'secunde',
    },

    watchlist: {
      add: 'Vreau să văd',
      added: 'E pe lista ta',
      remove: 'Scoate din listă',
      empty: 'Lista e goală',
      emptyText: 'Apasă „Vreau să văd” la un film și îl găsești aici.',
      browse: 'Vezi filmele',
      loginFirst: 'Intră în cont ca să-ți vezi lista.',
      full: 'Ai deja 500 de filme în listă. Scoate unul ca să adaugi altul.',
    },

    rating: {
      average: 'Nota medie',
      distribution: 'Cum s-au împărțit notele',
      share: 'Nota {value}: {votes}',
      yours: 'Nota ta',
      ask: 'Tu ce notă îi dai?',
      remove: 'Șterge nota',
      countsLater: 'Nota ta e salvată. Intră în medie la {time}, când contul împlinește o oră.',
      saved: 'Votul tău e salvat și pleacă singur când revine legătura.',
      savedForNow:
        'Votul tău pleacă singur când revine legătura. Până atunci, ține pagina deschisă.',
      waitsForLogin: 'Nota te așteaptă aici. Intră în cont ca să fie numărată.',
      words: [
        'De neprivit',
        'Foarte slab',
        'Slab',
        'Sub așteptări',
        'Așa și așa',
        'Merge',
        'Bun',
        'Foarte bun',
        'Excelent',
        'De neuitat',
      ],
    },

    reviews: {
      write: 'Scrie o recenzie',
      yours: 'Recenzia ta',
      placeholder: 'Ce ți-a plăcut, ce nu? Fără să dezvălui finalul.',
      publish: 'Publică recenzia',
      update: 'Salvează schimbările',
      remove: 'Șterge recenzia',
      cancel: 'Renunță',
      edit: 'Schimbă recenzia',
      more: 'Mai multe recenzii',
      empty: 'Încă nu a scris nimeni. Poți fi primul.',
      tooShort: forms({
        one: 'Mai scrie cel puțin un caracter.',
        few: 'Mai scrie cel puțin {n} caractere.',
        other: 'Mai scrie cel puțin {n} de caractere.',
      }),
      loginFirst: 'Intră în cont ca să scrii',
      published: 'Recenzia ta e publicată. Ceilalți o văd în câteva secunde.',
      anonymous: 'Spectator',
    },

    player: {
      play: 'Pornește filmul',
      playTrailer: 'Pornește trailerul',
      from: 'Se încarcă de pe YouTube.',
    },

    catalogue: {
      sort: 'Ordinea',
      byRating: 'După notă',
      byYear: 'După an',
      byAge: 'Adăugate recent',
      kind: 'Ce arăt',
      everything: 'Tot',
      onlyFilms: 'Doar filme',
      onlySeries: 'Doar seriale',
      upcoming: 'Doar premierele care urmează',
      more: 'Arată mai multe',
      empty: 'Niciun film nu se potrivește',
      emptyText: 'Scoate un filtru ca să vezi mai multe.',
      clear: 'Scoate filtrele',
    },

    search: {
      label: 'Titlu, regizor sau actor',
      hint: 'Scrie cel puțin trei litere. Greșelile de tastare nu contează.',
      results: forms({
        one: 'Un film găsit',
        few: '{n} filme găsite',
        other: '{n} de filme găsite',
      }),
      empty: 'Nu am găsit nimic pentru „{query}”',
      emptyText: 'Încearcă titlul original sau numele regizorului.',
    },

    login: {
      intro: 'Îți trimitem pe email un cod din șase cifre. Nu ai nevoie de parolă.',
      email: 'Adresa de email',
      send: 'Trimite codul',
      sent: 'Am trimis codul la {email}. E valabil 5 minute.',
      code: 'Codul din email',
      enter: 'Intră',
      resend: 'Trimite alt cod',
      resendIn: forms({
        one: 'Alt cod peste o secundă',
        few: 'Alt cod peste {n} secunde',
        other: 'Alt cod peste {n} de secunde',
      }),
      otherEmail: 'Folosește altă adresă',
    },

    account: {
      loginFirst: 'Ca să-ți vezi contul, intră mai întâi.',
      signedInAs: 'Intri cu {email}',
      name: 'Numele tău',
      nameHint: 'Apare lângă recenzii. Între 2 și 40 de caractere.',
      save: 'Salvează numele',
      savedName: 'Numele e salvat',
      devices: 'Dispozitive conectate',
      thisDevice: 'acesta',
      since: 'din {date}',
      close: 'Deconectează',
      closeAll: 'Deconectează peste tot',
      logout: 'Ieși din cont',
      unknownDevice: 'Dispozitiv necunoscut',
    },

    notFound: {
      title: 'Filmul ăsta nu e în program',
      text: 'Pagina nu există sau s-a mutat.',
      back: 'Înapoi la program',
    },

    errors: {
      retry: 'Încearcă din nou',
      generic: 'Nu a mers. Încearcă din nou peste câteva secunde.',
      offline: 'Nu ai conexiune la internet. Încearcă din nou când revine.',
      email: 'Adresa nu pare completă. Verifică partea de după @.',
      code: 'Codul are șase cifre.',
      otp_wrong: forms({
        one: 'Codul nu se potrivește. Mai ai o încercare.',
        few: 'Codul nu se potrivește. Mai ai {n} încercări.',
        other: 'Codul nu se potrivește. Mai ai {n} de încercări.',
      }),
      otp_expired: 'Codul nu mai e valabil. Cere altul.',
      otp_wait: 'Ți-am trimis deja un cod. Verifică emailul sau așteaptă un minut.',
      otp_too_many: 'Ai cerut prea multe coduri. Încearcă din nou peste o oră.',
      otp_unavailable: 'Nu putem trimite coduri acum. Încearcă peste un minut.',
      too_many_requests: 'Prea repede. Așteaptă câteva secunde.',
      film_not_released: 'Filmul nu a apărut încă. Notele se deschid după premieră.',
      displayName:
        'Numele are între 2 și 40 de caractere: litere, cifre, spații, punct sau cratimă.',
      olderList: 'Lista poate să nu fie la zi: nu am putut s-o citim din nou.',
      pageTitle: 'Pagina nu s-a încărcat',
      pageText: 'Serverul nu a răspuns. De obicei își revine în câteva secunde.',
    },
  },
};

type Text<T> = T extends string ? string : { [K in keyof T]: Text<T[K]> };
export type Messages = Text<typeof ro>;
