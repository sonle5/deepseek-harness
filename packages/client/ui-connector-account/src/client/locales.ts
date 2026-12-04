/** Locale-owned copy the connector account surfaces share; each registrant's own text arrives from the Host. */
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'

/** Dictionary namespace of the shared account copy. */
export const NS = 'connectorAccount'

/** Chinese dictionary and key source. */
export const zh = {
  close: '关闭',
  'action.cancel': '取消',
  'activation.later': '稍后',
  'outage.status': '已失去与账号服务的连接。',
  'outage.hint': '账号服务不再推送状态，按钮已暂停。重新连接即可恢复。',
  'outage.reconnect': '重新连接',
  'outage.operation': '你启动的授权操作可能仍在主机上运行。',
  'outage.open': '打开授权页',
  'failure.details': '排障信息：{details}',
  'notice.action-failed': '操作未完成，请重试',
  'notice.stream-failed': '已失去与账号服务的连接。请从插件页重新连接。',
}

/** Every key the shared account surfaces translate. */
export type ConnectorAccountKey = keyof typeof zh

/** English dictionary. */
export const en: Record<ConnectorAccountKey, string> = {
  close: 'Close',
  'action.cancel': 'Cancel',
  'activation.later': 'Later',
  'outage.status': 'Lost connection to the account service.',
  'outage.hint': 'Account status is no longer updating, so the buttons are paused. Reconnect to resume.',
  'outage.reconnect': 'Reconnect',
  'outage.operation': 'An authorization you started may still be in progress on the Host.',
  'outage.open': 'Open authorization page',
  'failure.details': 'Diagnostic: {details}',
  'notice.action-failed': 'The action did not finish. Try again.',
  'notice.stream-failed': 'Lost connection to the account service. Reconnect from the Plugins page.',
}

/** Japanese dictionary. */
export const ja: Record<ConnectorAccountKey, string> = {
  close: '閉じる',
  'action.cancel': 'キャンセル',
  'activation.later': '後で',
  'outage.status': 'アカウントサービスへの接続が失われました。',
  'outage.hint': 'アカウントの状態は更新されないため、ボタンは一時停止しています。再接続すると再開します。',
  'outage.reconnect': '再接続',
  'outage.operation': '開始した認証操作がホスト上でまだ進行中の可能性があります。',
  'outage.open': '認証ページを開く',
  'failure.details': '診断情報：{details}',
  'notice.action-failed': '操作が完了しませんでした。もう一度お試しください。',
  'notice.stream-failed': 'アカウントサービスへの接続が失われました。プラグイン画面から再接続してください。',
}

/** Spanish dictionary. */
export const es: Record<ConnectorAccountKey, string> = {
  close: 'Cerrar',
  'action.cancel': 'Cancelar',
  'activation.later': 'Más tarde',
  'outage.status': 'Se perdió la conexión con el servicio de cuentas.',
  'outage.hint': 'El estado de la cuenta ya no se actualiza, así que los botones están en pausa. Vuelva a conectar para reanudar.',
  'outage.reconnect': 'Volver a conectar',
  'outage.operation': 'Es posible que una autorización que inició siga en curso en el Host.',
  'outage.open': 'Abrir página de autorización',
  'failure.details': 'Diagnóstico: {details}',
  'notice.action-failed': 'La acción no se completó. Inténtelo de nuevo.',
  'notice.stream-failed': 'Se perdió la conexión con el servicio de cuentas. Vuelva a conectar desde la página de complementos.',
}

/** French dictionary. */
export const fr: Record<ConnectorAccountKey, string> = {
  close: 'Fermer',
  'action.cancel': 'Annuler',
  'activation.later': 'Plus tard',
  'outage.status': 'La connexion au service de comptes est perdue.',
  'outage.hint': 'L’état du compte ne se met plus à jour, les boutons sont donc en pause. Reconnectez-vous pour reprendre.',
  'outage.reconnect': 'Reconnecter',
  'outage.operation': 'Une autorisation que vous avez lancée peut encore être en cours sur l’hôte.',
  'outage.open': 'Ouvrir la page d’autorisation',
  'failure.details': 'Diagnostic : {details}',
  'notice.action-failed': 'L’action n’a pas abouti. Réessayez.',
  'notice.stream-failed': 'La connexion au service de comptes est perdue. Reconnectez-vous depuis la page des extensions.',
}

/** German dictionary. */
export const de: Record<ConnectorAccountKey, string> = {
  close: 'Schließen',
  'action.cancel': 'Abbrechen',
  'activation.later': 'Später',
  'outage.status': 'Verbindung zum Kontodienst verloren.',
  'outage.hint': 'Der Kontostatus wird nicht mehr aktualisiert, die Schaltflächen sind daher pausiert. Stellen Sie die Verbindung wieder her, um fortzufahren.',
  'outage.reconnect': 'Neu verbinden',
  'outage.operation': 'Eine von Ihnen gestartete Autorisierung läuft möglicherweise noch auf dem Host.',
  'outage.open': 'Autorisierungsseite öffnen',
  'failure.details': 'Diagnose: {details}',
  'notice.action-failed': 'Die Aktion wurde nicht abgeschlossen. Versuchen Sie es erneut.',
  'notice.stream-failed': 'Verbindung zum Kontodienst verloren. Stellen Sie auf der Plugins-Seite die Verbindung wieder her.',
}

/** Russian dictionary. */
export const ru: Record<ConnectorAccountKey, string> = {
  close: 'Закрыть',
  'action.cancel': 'Отмена',
  'activation.later': 'Позже',
  'outage.status': 'Связь со службой аккаунтов потеряна.',
  'outage.hint': 'Состояние аккаунта больше не обновляется, поэтому кнопки приостановлены. Подключитесь заново, чтобы продолжить.',
  'outage.reconnect': 'Подключиться заново',
  'outage.operation': 'Запущенная вами авторизация может по-прежнему выполняться на хосте.',
  'outage.open': 'Открыть страницу авторизации',
  'failure.details': 'Диагностика: {details}',
  'notice.action-failed': 'Действие не завершено. Повторите попытку.',
  'notice.stream-failed': 'Связь со службой аккаунтов потеряна. Подключитесь заново со страницы плагинов.',
}

/** Portuguese dictionary. */
export const pt: Record<ConnectorAccountKey, string> = {
  close: 'Fechar',
  'action.cancel': 'Cancelar',
  'activation.later': 'Mais tarde',
  'outage.status': 'A conexão com o serviço de contas foi perdida.',
  'outage.hint': 'O status da conta não é mais atualizado, então os botões estão pausados. Reconecte para continuar.',
  'outage.reconnect': 'Reconectar',
  'outage.operation': 'Uma autorização que você iniciou pode ainda estar em andamento no Host.',
  'outage.open': 'Abrir página de autorização',
  'failure.details': 'Diagnóstico: {details}',
  'notice.action-failed': 'A ação não foi concluída. Tente novamente.',
  'notice.stream-failed': 'A conexão com o serviço de contas foi perdida. Reconecte na página de plugins.',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    connectorAccount: ConnectorAccountKey
  }
}
