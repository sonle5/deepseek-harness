/** Product switcher copy owned by this plugin. */
export const zh = {
  'trigger.label': '切换产品',
  'product.superharness': 'Superharness',
  'product.composer': 'Composer',
  'status.starting': '正在启动 Composer…',
  'status.restarting': '正在重新启动 Composer（第 {attempt} 次）…',
  'status.failed': 'Composer 启动失败。',
  'status.details': '详细信息',
  'status.showLog': '显示日志',
  'status.revealFailed': '无法显示日志文件，它可能已被移除。',
  'status.incompatible': '当前 Composer 版本不兼容。请更新 Superharness 后再切换。',
  'status.codexRestart': '请重新启动 Codex Desktop 以完成切换。',
  'status.external': '正在单独运行',
  'status.externalDetail': 'Composer 正在独立窗口中运行。切换回 Superharness 可在此继续工作。',
  'status.retry': '重试',
  'region.label': 'Composer 视图',
  'nav.label': 'Composer 导航',
}

/** English product switcher copy. */
export const en = {
  'trigger.label': 'Switch product',
  'product.superharness': 'Superharness',
  'product.composer': 'Composer',
  'status.starting': 'Starting Composer…',
  'status.restarting': 'Restarting Composer (attempt {attempt})…',
  'status.failed': 'Composer could not start.',
  'status.details': 'Details',
  'status.showLog': 'Show log',
  'status.revealFailed': 'The log file could not be shown. It may have been removed.',
  'status.incompatible': 'This Composer version is incompatible. Update Superharness, then switch again.',
  'status.codexRestart': 'Restart Codex Desktop to finish switching.',
  'status.external': 'Running separately',
  'status.externalDetail': 'Composer is running in its own window. Switch back to Superharness to work here.',
  'status.retry': 'Retry',
  'region.label': 'Composer view',
  'nav.label': 'Composer navigation',
} satisfies Record<keyof typeof zh, string>

/** Japanese dictionary, checked against the English keys. */
export const ja = {
  'trigger.label': 'プロダクトを切り替え',
  'product.superharness': 'Superharness',
  'product.composer': 'Composer',
  'status.starting': 'Composer を起動しています…',
  'status.restarting': 'Composer を再起動しています（{attempt} 回目）…',
  'status.failed': 'Composer を起動できませんでした。',
  'status.details': '詳細',
  'status.showLog': 'ログを表示',
  'status.revealFailed': 'ログファイルを表示できませんでした。削除された可能性があります。',
  'status.incompatible': 'この Composer バージョンには対応していません。Superharness を更新してから切り替えてください。',
  'status.codexRestart': '切り替えを完了するには Codex Desktop を再起動してください。',
  'status.external': '別ウィンドウで実行中',
  'status.externalDetail': 'Composer は独立したウィンドウで実行されています。ここで作業するには Superharness に戻してください。',
  'status.retry': '再試行',
  'region.label': 'Composer ビュー',
  'nav.label': 'Composer ナビゲーション',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  'trigger.label': 'Cambiar de producto',
  'product.superharness': 'Superharness',
  'product.composer': 'Composer',
  'status.starting': 'Iniciando Composer…',
  'status.restarting': 'Reiniciando Composer (intento {attempt})…',
  'status.failed': 'No se pudo iniciar Composer.',
  'status.details': 'Detalles',
  'status.showLog': 'Mostrar registro',
  'status.revealFailed': 'No se pudo mostrar el archivo de registro. Es posible que se haya eliminado.',
  'status.incompatible': 'Esta versión de Composer no es compatible. Actualiza Superharness y vuelve a cambiar.',
  'status.codexRestart': 'Reinicia Codex Desktop para terminar el cambio.',
  'status.external': 'En ejecución aparte',
  'status.externalDetail': 'Composer se está ejecutando en su propia ventana. Vuelve a Superharness para trabajar aquí.',
  'status.retry': 'Reintentar',
  'region.label': 'Vista de Composer',
  'nav.label': 'Navegación de Composer',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  'trigger.label': 'Changer de produit',
  'product.superharness': 'Superharness',
  'product.composer': 'Composer',
  'status.starting': 'Démarrage de Composer…',
  'status.restarting': 'Redémarrage de Composer (tentative {attempt})…',
  'status.failed': 'Impossible de démarrer Composer.',
  'status.details': 'Détails',
  'status.showLog': 'Afficher le journal',
  'status.revealFailed': 'Impossible d’afficher le fichier journal. Il a peut-être été supprimé.',
  'status.incompatible': 'Cette version de Composer est incompatible. Mettez à jour Superharness, puis réessayez.',
  'status.codexRestart': 'Redémarrez Codex Desktop pour terminer le changement.',
  'status.external': 'Exécution séparée',
  'status.externalDetail': 'Composer s’exécute dans sa propre fenêtre. Revenez à Superharness pour travailler ici.',
  'status.retry': 'Réessayer',
  'region.label': 'Vue Composer',
  'nav.label': 'Navigation Composer',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  'trigger.label': 'Produkt wechseln',
  'product.superharness': 'Superharness',
  'product.composer': 'Composer',
  'status.starting': 'Composer wird gestartet…',
  'status.restarting': 'Composer wird neu gestartet (Versuch {attempt})…',
  'status.failed': 'Composer konnte nicht gestartet werden.',
  'status.details': 'Details',
  'status.showLog': 'Protokoll anzeigen',
  'status.revealFailed': 'Die Protokolldatei konnte nicht angezeigt werden. Möglicherweise wurde sie entfernt.',
  'status.incompatible': 'Diese Composer-Version ist nicht kompatibel. Aktualisieren Sie Superharness und wechseln Sie erneut.',
  'status.codexRestart': 'Starten Sie Codex Desktop neu, um den Wechsel abzuschließen.',
  'status.external': 'Läuft separat',
  'status.externalDetail': 'Composer läuft in einem eigenen Fenster. Wechseln Sie zurück zu Superharness, um hier zu arbeiten.',
  'status.retry': 'Erneut versuchen',
  'region.label': 'Composer-Ansicht',
  'nav.label': 'Composer-Navigation',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  'trigger.label': 'Переключить продукт',
  'product.superharness': 'Superharness',
  'product.composer': 'Composer',
  'status.starting': 'Запуск Composer…',
  'status.restarting': 'Перезапуск Composer (попытка {attempt})…',
  'status.failed': 'Не удалось запустить Composer.',
  'status.details': 'Подробности',
  'status.showLog': 'Показать журнал',
  'status.revealFailed': 'Не удалось показать файл журнала. Возможно, он удалён.',
  'status.incompatible': 'Эта версия Composer несовместима. Обновите Superharness и повторите переключение.',
  'status.codexRestart': 'Перезапустите Codex Desktop, чтобы завершить переключение.',
  'status.external': 'Работает отдельно',
  'status.externalDetail': 'Composer работает в отдельном окне. Вернитесь в Superharness, чтобы работать здесь.',
  'status.retry': 'Повторить',
  'region.label': 'Представление Composer',
  'nav.label': 'Навигация Composer',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  'trigger.label': 'Alternar produto',
  'product.superharness': 'Superharness',
  'product.composer': 'Composer',
  'status.starting': 'Iniciando o Composer…',
  'status.restarting': 'Reiniciando o Composer (tentativa {attempt})…',
  'status.failed': 'Não foi possível iniciar o Composer.',
  'status.details': 'Detalhes',
  'status.showLog': 'Mostrar registro',
  'status.revealFailed': 'Não foi possível mostrar o arquivo de registro. Ele pode ter sido removido.',
  'status.incompatible': 'Esta versão do Composer é incompatível. Atualize o Superharness e tente alternar novamente.',
  'status.codexRestart': 'Reinicie o Codex Desktop para concluir a alternância.',
  'status.external': 'Executando separadamente',
  'status.externalDetail': 'O Composer está sendo executado em uma janela própria. Volte ao Superharness para trabalhar aqui.',
  'status.retry': 'Tentar novamente',
  'region.label': 'Visualização do Composer',
  'nav.label': 'Navegação do Composer',
} satisfies Record<keyof typeof en, string>

/** Dictionary key domain of the product switcher namespace. */
export type ProductSwitcherKey = keyof typeof en

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Product switcher labels and Composer placeholder states. */
    productSwitcher: ProductSwitcherKey
  }
}
