type CreatorQuestionnaireSidebarPanelProps = {
  navigator: React.ReactNode;
  settings: React.ReactNode;
  answerTools: React.ReactNode;
  answerReview: React.ReactNode;
};

export function CreatorQuestionnaireSidebarPanel({
  navigator,
  settings,
  answerTools,
  answerReview,
}: CreatorQuestionnaireSidebarPanelProps) {
  return (
    <div className="space-y-4">
      {settings}
      {navigator}
      {answerTools}
      {answerReview}
    </div>
  );
}
