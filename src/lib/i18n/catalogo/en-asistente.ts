/** Frases en inglés: el globito flotante (el asistente de cada pantalla) y los mensajes del Copiloto cuando contesta
 *  Claude Haiku por la API de Anthropic. Clave = el texto en castellano tal cual está en el código. */
const EN: Record<string, string> = {
  // --- src/components/copiloto/globito-flotante.tsx
  "Abrir el asistente": "Open the assistant",
  "Cerrar el asistente": "Close the assistant",
  "Asistente": "Assistant",
  "Responde con los datos del tablero y cita de dónde salen.": "Answers with the dashboard's data and cites where it comes from.",
  "Preguntame lo que quieras sobre el mercado, nuestras ventas o la competencia. Si estás en una pantalla con filtros, la leo.":
    "Ask me anything about the market, our sales or the competition. If you are on a screen with filters, I read them.",
  "¿Qué estoy mirando en esta pantalla?": "What am I looking at on this screen?",
  "Pregunta para el asistente": "Question for the assistant",
  "Preguntale al asistente…": "Ask the assistant…",
  "Nueva conversación": "New conversation",
  "Abrir el Copiloto": "Open the Copilot",
  "Seguir en el Copiloto": "Continue in the Copilot",
  "¿Te ayudo con los datos?": "Can I help you with the data?",
  "Tenés una respuesta del asistente": "You have a reply from the assistant",

  // --- src/lib/copiloto/claude.ts y src/app/api/copiloto/route.ts (lo que ve la persona cuando el modelo falla)
  "El modelo no respondió a tiempo. Probá de nuevo.": "The model did not answer in time. Try again.",
  "No se pudo contactar al modelo. Probá de nuevo en un momento.": "The model could not be reached. Try again in a moment.",
  "La clave de la API del modelo no es válida. Avisá a quien administra el tablero.":
    "The model's API key is not valid. Tell whoever manages the dashboard.",
  "El modelo está recibiendo demasiados pedidos a la vez. Probá de nuevo en un momento.":
    "The model is getting too many requests at once. Try again in a moment.",
  "La cuenta del modelo se quedó sin crédito. Avisá a quien administra el tablero.":
    "The model account is out of credit. Tell whoever manages the dashboard.",
  "El modelo no está disponible en este momento. Probá de nuevo en un momento.":
    "The model is not available right now. Try again in a moment.",
  "El modelo rechazó el pedido ({status}): {detalle}": "The model rejected the request ({status}): {detalle}",
  "Hiciste muchas preguntas seguidas. Esperá {segundos} segundos y seguí.":
    "You have asked many questions in a row. Wait {segundos} seconds and carry on.",
};

export default EN;
