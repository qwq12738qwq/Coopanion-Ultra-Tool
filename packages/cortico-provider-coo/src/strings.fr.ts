import type { en } from './strings.ts';

export const cooText: Partial<typeof en> = {
  description: (names: readonly string[]) => `Un seul module pour ${names.join(', ')} ; l'URL de base indique de quel service il s'agit et quel protocole il utilise. Le raisonnement a quatre niveaux.`,
  tiers: { off: 'Sans raisonnement', low: 'Raisonnement · rapide', high: 'Raisonnement · standard', max: 'Raisonnement · maximal' },
  protocol: 'Protocole',
  protocolHint: "Non défini : un service listé utilise son propre protocole, toute autre URL utilise responses. responses : POST <URL>/responses ; chat : POST <URL>/chat/completions ; anthropic : la Messages API, avec l'URL avant /v1 ; gemini : la Gemini API, avec l'URL avant /models.",
  badProtocol: (protocols: string) => `Le protocole doit être l'un de ${protocols}`,
  pastReasoning: 'Raisonnement passé',
  pastReasoningHint: "Non défini : suit keepPastThinking de Core. off : aucun raisonnement passé n'est renvoyé ; keep : tout ; enhanced : uniquement le tour en cours, et dans ce tour seulement les deux dernières fenêtres de pas environ. Protocole chat uniquement.",
  badPastReasoning: (modes: string) => `Le raisonnement passé doit être l'un de ${modes}`,
  turnWindow: 'Fenêtre de raisonnement',
  turnWindowHint: "Nombre de pas de raisonnement que enhanced garde dans un tour ; 8 par défaut. Les pas sont approximatifs : une réponse du modèle avec appels d'outils compte pour un pas, les résultats d'outils ne comptent pas.",
  parallelToolCalls: 'Appels d\'outils en parallèle',
  parallelToolCallsHint: 'Envoie parallel_tool_calls pour que le modèle propose plusieurs appels d\'outils indépendants dans une même réponse ; un service qui ne gère pas ce champ l\'ignore.',
  retryAttempts: 'Tentatives',
  retryAttemptsHint: 'Vide ou 0 : un seul envoi. En cas de coupure, de 429 ou de 5xx, nouvel essai à ce niveau jusqu\'à ce nombre (pause de 1 s, 4 s, puis 10 s répété) ; ensuite l\'application peut réessayer le tour entier.',
  badParallelToolCalls: 'parallelToolCalls vaut true ou false.',
  httpRemote: "Une adresse distante doit utiliser https : http n'est pas chiffré, l'API Key et la conversation circuleraient en clair. Les adresses de cet ordinateur ou du réseau local peuvent utiliser http.",
  chatgpt: {
    panel: 'Compte ChatGPT',
    description: "Connexion avec un compte ChatGPT ; les requêtes sont décomptées de l'offre ChatGPT de ce compte.",
    signedOut: 'Non connecté à ChatGPT',
    returnToApp: "L'application affiche le résultat de la connexion. Vous pouvez fermer cet onglet.",
    reasons: { access_denied: "l'accès n'a pas été accordé", plan_not_granted: "le compte n'a pas autorisé l'usage de son offre ChatGPT", invalid_token_response: 'le service a répondu, mais le format de la réponse est incompatible', unsupported_country_region_territory: "votre région n'est pas prise en charge par ce service ; régions prises en charge : https://developers.openai.com/api/docs/supported-countries", timeout: 'la connexion dans le navigateur a expiré' },
  },
};
