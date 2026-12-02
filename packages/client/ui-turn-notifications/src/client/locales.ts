/** English settings copy for Desktop turn notifications. */
export const en = {
  'settings.title': 'Notifications',
  'settings.description': 'Notify when a task finishes, fails or needs approval while the app is in the background, and show waiting approvals on the app icon',
  'settings.error': 'Could not save. Please try again.',
  'settings.blocked': 'Notifications are blocked in system settings',
  'settings.openSystemSettings': 'Open system settings',
}

/** Keys shared by every dictionary. */
export type TurnNotificationKey = keyof typeof en

/** Chinese settings copy. */
export const zh: Record<TurnNotificationKey, string> = {
  'settings.title': '通知',
  'settings.description': '应用在后台时，任务完成、出错或等待审批会发送系统通知，并在应用图标上显示等待审批的数量',
  'settings.error': '保存失败，请重试',
  'settings.blocked': '系统设置已阻止通知',
  'settings.openSystemSettings': '打开系统设置',
}

/** Japanese settings copy. */
export const ja: Record<TurnNotificationKey, string> = {
  'settings.title': '通知',
  'settings.description': 'アプリがバックグラウンドにあるとき、タスクの完了、エラー、承認待ちを通知し、承認待ちの数をアプリアイコンに表示します',
  'settings.error': '保存できませんでした。再試行してください。',
  'settings.blocked': 'システム設定で通知がブロックされています',
  'settings.openSystemSettings': 'システム設定を開く',
}

/** Spanish settings copy. */
export const es: Record<TurnNotificationKey, string> = {
  'settings.title': 'Notificaciones',
  'settings.description': 'Avisa cuando una tarea termina, falla o necesita aprobación mientras la aplicación está en segundo plano, y muestra las aprobaciones pendientes en el icono de la aplicación',
  'settings.error': 'No se pudo guardar. Por favor inténtalo de nuevo.',
  'settings.blocked': 'Las notificaciones están bloqueadas en la configuración del sistema',
  'settings.openSystemSettings': 'Abrir configuración del sistema',
}

/** French settings copy. */
export const fr: Record<TurnNotificationKey, string> = {
  'settings.title': 'Notifications',
  'settings.description': "Avertit lorsqu'une tâche se termine, échoue ou attend une approbation pendant que l'application est en arrière-plan, et affiche les approbations en attente sur l'icône de l'application",
  'settings.error': "Impossible d'enregistrer. Veuillez réessayer.",
  'settings.blocked': 'Les notifications sont bloquées dans les réglages du système',
  'settings.openSystemSettings': 'Ouvrir les réglages du système',
}

/** German settings copy. */
export const de: Record<TurnNotificationKey, string> = {
  'settings.title': 'Benachrichtigungen',
  'settings.description': 'Benachrichtigt, wenn eine Aufgabe im Hintergrund abgeschlossen wird, fehlschlägt oder eine Genehmigung benötigt, und zeigt ausstehende Genehmigungen am App-Symbol an',
  'settings.error': 'Konnte nicht gespeichert werden. Bitte versuchen Sie es erneut.',
  'settings.blocked': 'Benachrichtigungen sind in den Systemeinstellungen blockiert',
  'settings.openSystemSettings': 'Systemeinstellungen öffnen',
}

/** Russian settings copy. */
export const ru: Record<TurnNotificationKey, string> = {
  'settings.title': 'Уведомления',
  'settings.description': 'Уведомляет, когда задача завершается, завершается с ошибкой или ждёт одобрения, пока приложение в фоне, и показывает ожидающие одобрения на значке приложения',
  'settings.error': 'Не удалось сохранить. Пожалуйста, попробуйте еще раз.',
  'settings.blocked': 'Уведомления заблокированы в системных настройках',
  'settings.openSystemSettings': 'Открыть системные настройки',
}

/** Portuguese settings copy. */
export const pt: Record<TurnNotificationKey, string> = {
  'settings.title': 'Notificações',
  'settings.description': 'Avisa quando uma tarefa termina, falha ou precisa de aprovação enquanto o aplicativo está em segundo plano, e mostra as aprovações pendentes no ícone do aplicativo',
  'settings.error': 'Não foi possível salvar. Por favor, tente novamente.',
  'settings.blocked': 'As notificações estão bloqueadas nas configurações do sistema',
  'settings.openSystemSettings': 'Abrir configurações do sistema',
}
