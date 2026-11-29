/** Copy for the API Session-log upload preference. */
export const en = {
  title: 'Upload Session Log when using the official model API',
  description: 'Sends Session logs to DeepSeek with official DeepSeek API requests to help improve DeepSeek models.',
  saved: 'Preference saved',
  failed: 'Could not save preference',
}

/** Chinese preference copy. */
export const zh: Record<keyof typeof en, string> = {
  title: '在使用官方模型 API 时上传 Session Log',
  description: '随 DeepSeek 官方 API 请求将 Session Log 发送给 DeepSeek，用于改进 DeepSeek 模型。',
  saved: '设置已保存',
  failed: '无法保存设置',
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  'title': '公式モデル API 使用時にセッションログをアップロード',
  'description': 'DeepSeek 公式 API へのリクエストとともにセッションログを DeepSeek に送信し、DeepSeek モデルの改善に役立てます。',
  'saved': '設定を保存しました',
  'failed': '設定を保存できませんでした',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  title: 'Cargar registro de sesión cuando utilice el modelo oficial API',
  description: 'Envía los registros de sesión a DeepSeek con las solicitudes a la API oficial de DeepSeek para ayudar a mejorar los modelos DeepSeek.',
  saved: 'Preferencia guardada',
  failed: 'No se pudo guardar la preferencia',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  title: "Téléchargez le journal de session lors de l'utilisation du modèle officiel API",
  description: 'Envoie les journaux de session à DeepSeek avec les requêtes à l’API officielle DeepSeek pour aider à améliorer les modèles DeepSeek.',
  saved: 'Préférence enregistrée',
  failed: "Impossible d'enregistrer la préférence",
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  title: 'Laden Sie das Sitzungsprotokoll hoch, wenn Sie das offizielle Modell API verwenden',
  description: 'Sendet Sitzungsprotokolle mit Anfragen an die offizielle DeepSeek-API an DeepSeek, um DeepSeek-Modelle zu verbessern.',
  saved: 'Präferenz gespeichert',
  failed: 'Präferenz konnte nicht gespeichert werden',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  title: 'Загрузить журнал сеансов при использовании официальной модели API',
  description: 'Отправляет журналы сеансов в DeepSeek вместе с запросами к официальному API DeepSeek, чтобы помочь улучшить модели DeepSeek.',
  saved: 'Предпочтение сохранено.',
  failed: 'Не удалось сохранить предпочтения.',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  title: 'Carregar log de sessão ao usar o modelo oficial API',
  description: 'Envia os logs de sessão para a DeepSeek com as solicitações à API oficial da DeepSeek para ajudar a melhorar os modelos DeepSeek.',
  saved: 'Preferência salva',
  failed: 'Não foi possível salvar a preferência',
} satisfies Record<keyof typeof en, string>
