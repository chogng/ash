use crate::context;
use crate::keymap::KeyEvent;
use crate::keymap::bindings;
use crate::nls::Language;
use crate::nls::Text;
use crate::render::RenderContext;
use crate::widgets::key_hint::KeyHints;
use crate::widgets::list_selection;
use crate::widgets::list_selection::ListSelectionGroup;
use crate::widgets::list_selection::ListSelectionItem;
use crate::widgets::list_selection::ListSelectionModel;
use crate::widgets::list_selection::ListSelectionPointerTarget;
use crate::widgets::list_selection::ListSelectionState;
use crate::widgets::navigation::Navigation;
use crate::widgets::tab_list;
use crate::widgets::tab_list::TabListInputOutcome;
use crate::widgets::tab_list::TabListItem;
use crate::widgets::tab_list::TabListState;
use ash_app_server_client::AppServerClient;
use ash_app_server_client::ClientError;
use ash_app_server_client::JsonRpcTransport;
use ash_app_server_protocol::protocol::account::AccountRateLimitWindowDto;
use ash_app_server_protocol::protocol::account::AccountRateLimitsReadParams;
use ash_app_server_protocol::protocol::account::AccountRateLimitsReadResult;
use ash_app_server_protocol::protocol::account::AccountStatusDto;
use chrono::DateTime;
use crossterm::event::KeyCode;
use crossterm::event::KeyEventKind;
use crossterm::event::KeyModifiers;
use ratatui::Frame;
use ratatui::layout::Position;
use ratatui::layout::Rect;
use std::sync::LazyLock;

pub(crate) enum Event {
    Opened(Box<Panel>),
    QuotasLoaded(ListSelectionModel),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Command {
    Open,
    ReadQuotas,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Outcome {
    ReadQuotas,
    Consumed,
    Dismiss,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Page {
    Context,
    Quotas,
}

impl TabListItem for Page {
    fn tab_label(&self) -> &str {
        match self {
            Self::Context => "Context",
            Self::Quotas => "Account quotas",
        }
    }
}

#[derive(Debug)]
enum Quotas {
    Unrequested,
    Loading(ListSelectionState),
    Ready(ListSelectionState),
}

#[derive(Debug)]
enum ContextPage {
    Loaded(context::Panel),
    Unavailable(Text),
}

#[derive(Debug)]
pub(crate) struct Panel {
    tabs: TabListState<Page>,
    context: ContextPage,
    quotas: Quotas,
    tabs_focused: bool,
    language: Language,
}

impl Panel {
    fn new(context: ContextPage) -> Self {
        Self {
            tabs: TabListState::new(vec![Page::Context, Page::Quotas]),
            context,
            quotas: Quotas::Unrequested,
            tabs_focused: true,
            language: Language::English,
        }
    }

    fn page(&self) -> Page {
        *self.tabs.active_tab().expect("both Usage tabs are enabled")
    }

    pub(crate) fn finish(&mut self, model: ListSelectionModel) {
        if matches!(self.quotas, Quotas::Loading(_)) {
            let mut state = ListSelectionState::new(model);
            state.localize(self.language);
            self.quotas = Quotas::Ready(state);
        }
    }

    fn quotas(&self) -> Option<&ListSelectionState> {
        match (&self.quotas, self.page()) {
            (Quotas::Ready(state) | Quotas::Loading(state), Page::Quotas) => Some(state),
            _ => None,
        }
    }

    fn select_tab(&mut self, outcome: TabListInputOutcome) -> Outcome {
        self.tabs_focused = true;
        if outcome == TabListInputOutcome::ActiveChanged
            && self.page() == Page::Quotas
            && matches!(self.quotas, Quotas::Unrequested)
        {
            let mut state = ListSelectionState::new(message("Loading account quotas…"));
            state.localize(self.language);
            self.quotas = Quotas::Loading(state);
            return Outcome::ReadQuotas;
        }
        Outcome::Consumed
    }

    pub(crate) fn handle_key(&mut self, key: KeyEvent, body: Rect) -> Outcome {
        if bindings::CLOSE.matches(key) {
            return if key.kind == KeyEventKind::Press {
                Outcome::Dismiss
            } else {
                Outcome::Consumed
            };
        }
        if bindings::TAB_NEXT.matches(key)
            || bindings::TAB_PREVIOUS.matches(key)
            || (self.tabs_focused && (bindings::LEFT.matches(key) || bindings::RIGHT.matches(key)))
        {
            let outcome = self.tabs.handle_key(key);
            return self.select_tab(outcome);
        }
        if self.tabs_focused && (bindings::NEXT.matches(key) || bindings::ENTER_LIST.matches(key)) {
            if key.kind == KeyEventKind::Press {
                self.tabs_focused = false;
            }
            return Outcome::Consumed;
        }
        if self.page() == Page::Context {
            if let ContextPage::Loaded(context) = &mut self.context {
                match context.handle_key(key, body) {
                    context::Outcome::FocusPrevious => self.tabs_focused = true,
                    context::Outcome::Dismiss => return Outcome::Dismiss,
                    context::Outcome::Consumed => {}
                }
            }
        } else if let Quotas::Ready(state) = &mut self.quotas {
            // The outer tabs own Tab. Use arrows for the provider tabs inside Quotas.
            let key = if state.show_tabs() && bindings::RIGHT.matches(key) {
                crossterm::event::KeyEvent::new_with_kind(
                    KeyCode::Tab,
                    KeyModifiers::NONE,
                    key.kind,
                )
                .into()
            } else if state.show_tabs() && bindings::LEFT.matches(key) {
                crossterm::event::KeyEvent::new_with_kind(
                    KeyCode::BackTab,
                    KeyModifiers::SHIFT,
                    key.kind,
                )
                .into()
            } else {
                key
            };
            if key.kind == KeyEventKind::Press && key.code == KeyCode::Up && state.tabs_focused() {
                self.tabs_focused = true;
            } else if state.handle_key(key)
                == list_selection::ListSelectionInputOutcome::FocusPrevious
            {
                self.tabs_focused = true;
            }
        }
        Outcome::Consumed
    }

    pub(crate) fn scroll(&mut self, navigation: Navigation, body: Rect) {
        self.tabs_focused = false;
        if self.page() == Page::Context {
            if let ContextPage::Loaded(context) = &mut self.context {
                context.scroll(navigation, body);
            }
        } else if let Quotas::Ready(state) = &mut self.quotas {
            let [_, content] = quota_areas(state, body);
            let lines = match navigation {
                Navigation::Previous => -1,
                Navigation::Next => 1,
                Navigation::PagePrevious => -(content.height as i16),
                Navigation::PageNext => content.height as i16,
                Navigation::First => i16::MIN,
                Navigation::Last => i16::MAX,
            };
            state.scroll_with_selection(content, lines);
        }
    }

    pub(crate) fn tab_at(&self, area: Rect, position: Position) -> Option<usize> {
        tab_list::localized_index_at(self.tabs.tabs(), area, position, self.language)
    }

    pub(crate) fn quota_target_at(
        &self,
        area: Rect,
        position: Position,
    ) -> Option<ListSelectionPointerTarget> {
        let state = self.quotas()?;
        let [tabs, content] = quota_areas(state, area);
        list_selection::pointer_target_at(state, tabs, content, position)
    }

    pub(crate) fn click_tab(&mut self, index: usize) -> Outcome {
        let outcome = self.tabs.select(index);
        self.select_tab(outcome)
    }

    pub(crate) fn click_quota(&mut self, target: &ListSelectionPointerTarget) {
        if let Quotas::Ready(state) = &mut self.quotas {
            state.focus_pointer(target);
            self.tabs_focused = false;
        }
    }

    pub(crate) fn tab_rows(&self, width: u16) -> u16 {
        tab_list::localized_desired_height(self.tabs.tabs(), width, self.language)
    }

    pub(crate) fn body_rows(&self, width: u16) -> u16 {
        self.quotas().map_or_else(
            || match &self.context {
                ContextPage::Loaded(panel) => panel.body_rows(width),
                ContextPage::Unavailable(message) => {
                    crate::render::wrapped_height(&[ratatui::text::Line::raw(&**message)], width)
                        .min(usize::from(u16::MAX)) as u16
                }
            },
            |state| state.tab_rows(width).saturating_add(state.body_rows(width)),
        )
    }

    pub(crate) fn draw_tabs(
        &self,
        frame: &mut Frame<'_>,
        area: Rect,
        hovered: Option<usize>,
        pressed: Option<usize>,
        context: RenderContext<'_>,
    ) {
        tab_list::draw(
            frame,
            area,
            &self.tabs,
            self.tabs_focused,
            hovered,
            pressed,
            context,
        );
    }

    pub(crate) fn draw_body(
        &self,
        frame: &mut Frame<'_>,
        area: Rect,
        hovered: Option<&ListSelectionPointerTarget>,
        pressed: Option<&ListSelectionPointerTarget>,
        context: RenderContext<'_>,
    ) {
        if let Some(state) = self.quotas() {
            let [tabs, content] = quota_areas(state, area);
            let tab = |target: Option<&ListSelectionPointerTarget>| match target {
                Some(ListSelectionPointerTarget::Tab(index)) => Some(*index),
                _ => None,
            };
            list_selection::draw_tabs(frame, tabs, state, tab(hovered), tab(pressed), context);
            list_selection::draw_body_with_pointer(
                frame, content, state, hovered, pressed, context,
            );
        } else {
            match &self.context {
                ContextPage::Loaded(panel) => panel.draw_body(frame, area, None, None, context),
                ContextPage::Unavailable(message) => frame.render_widget(
                    ratatui::widgets::Paragraph::new(&**message)
                        .style(ratatui::style::Style::default().fg(context.muted()))
                        .wrap(ratatui::widgets::Wrap { trim: false }),
                    area,
                ),
            }
        }
    }
}

fn quota_areas(state: &ListSelectionState, area: Rect) -> [Rect; 2] {
    let height = state.tab_rows(area.width).min(area.height);
    [
        Rect { height, ..area },
        Rect {
            y: area.y.saturating_add(height),
            height: area.height - height,
            ..area
        },
    ]
}

impl crate::app::command_panel::PanelContent for Panel {
    fn body(&self) -> crate::app::command_panel::CommandPanelBody<'_> {
        crate::app::command_panel::CommandPanelBody::Usage(self)
    }

    fn key_hints(&self) -> &KeyHints {
        static CONTEXT: LazyLock<KeyHints> = LazyLock::new(|| usage_hints(false));
        static QUOTAS: LazyLock<KeyHints> = LazyLock::new(|| usage_hints(true));
        if !self.tabs_focused && self.quotas().is_some_and(ListSelectionState::show_tabs) {
            &QUOTAS
        } else {
            &CONTEXT
        }
    }

    fn selection(&self) -> Option<&ListSelectionState> {
        self.quotas()
    }

    fn localize(&mut self, language: Language) {
        self.language = language;
        match &mut self.context {
            ContextPage::Loaded(panel) => panel.localize(language),
            ContextPage::Unavailable(message) => message.localize(language),
        }
        match &mut self.quotas {
            Quotas::Ready(state) | Quotas::Loading(state) => state.localize(language),
            Quotas::Unrequested => {}
        }
    }
}

fn usage_hints(providers: bool) -> KeyHints {
    let mut hints = KeyHints::compact().with_compact_action("Tab", "tabs");
    if providers {
        hints = hints.with_compact_action("←/→", "providers");
    }
    hints
        .with_compact_action("↑/↓", "scroll")
        .with_compact_action("Esc", "close")
}

pub(crate) async fn open<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    scope: Option<context::RequestScope<'_>>,
) -> Event {
    let context = match context::load_panel(
        client,
        scope,
        ash_app_server_protocol::protocol::model::ContextReadDetail::Usage,
    )
    .await
    {
        Ok(panel) => ContextPage::Loaded(panel),
        Err(error) => ContextPage::Unavailable(Text::template(
            "Could not load context usage: {0}",
            vec![Text::literal(error.to_string())],
        )),
    };
    Event::Opened(Box::new(Panel::new(context)))
}

pub(crate) async fn read_quotas<T: JsonRpcTransport>(client: &mut AppServerClient<T>) -> Event {
    Event::QuotasLoaded(
        load_quotas(client)
            .await
            .unwrap_or_else(|error| message(&error)),
    )
}

async fn load_quotas<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
) -> Result<ListSelectionModel, String> {
    let accounts = client.read_accounts().await.map_err(query_error)?;
    let accounts: Vec<_> = accounts
        .accounts
        .into_iter()
        .filter(|account| {
            matches!(
                account.provider.as_str(),
                "chatgpt-subscription"
                    | "kimi-subscription"
                    | "xai-subscription"
                    | "bigmodel-coding-plan"
                    | "zai-coding-plan"
                    | "bigmodel-start-plan"
                    | "zai-start-plan"
            )
        })
        .collect();
    if accounts.is_empty() {
        return Ok(message("Sign in to a subscription: /config > Providers."));
    }
    let mut groups = Vec::new();
    let mut reconnect = None;
    for account in accounts {
        let name = match account.provider.as_str() {
            "xai-subscription" => "xAI",
            "kimi-subscription" => "Kimi",
            "bigmodel-coding-plan" => "BigModel",
            "zai-coding-plan" => "Z.AI",
            "bigmodel-start-plan" => "BigModel Start Plan",
            "zai-start-plan" => "Z.AI Start Plan",
            _ => "ChatGPT",
        };
        if account.status != AccountStatusDto::Ready {
            reconnect.get_or_insert(name);
            continue;
        }
        // Each subscription owns its result; one provider's failure must not hide
        // successful queries or prevent the remaining accounts from being read.
        let group = match client
            .read_account_rate_limits(AccountRateLimitsReadParams {
                provider: account.provider,
                account_id: account.account_id,
            })
            .await
        {
            Ok(usage) => choices(usage),
            Err(error) => ListSelectionGroup::new(name, vec![detail("Status", query_error(error))]),
        };
        groups.push(group);
    }
    if groups.is_empty() {
        return Ok(message(&format!(
            "Reconnect {} in /config > Providers.",
            reconnect.expect("all subscription accounts are unavailable")
        )));
    }
    let single = groups.len() == 1;
    let mut model = ListSelectionModel::new("Account quotas", groups);
    if single {
        model = model.without_tab_bar();
    }
    Ok(model)
}

fn query_error(error: ClientError) -> String {
    match error {
        ClientError::Server { message, .. } if message == "AccountChanged" => {
            "Account changed. Run /usage again.".into()
        }
        ClientError::Server { message, .. }
            if matches!(
                message.as_str(),
                "AccountAuthenticationRequired" | "AccountUnavailable"
            ) =>
        {
            "Reconnect the account in /config > Providers.".into()
        }
        _ => "Could not load account usage. Run /usage to retry.".into(),
    }
}

fn message(text: &str) -> ListSelectionModel {
    ListSelectionModel::new("Account quotas", vec![ListSelectionGroup::new("", vec![])])
        .without_tab_bar()
        .with_empty_message(text)
}

fn choices(usage: AccountRateLimitsReadResult) -> ListSelectionGroup {
    if let Some(xai) = usage.xai {
        return xai_choices(usage.plan, xai);
    }
    let (provider, plan_label) = match usage.provider.as_str() {
        "kimi-subscription" => ("Kimi", "Kimi plan"),
        "bigmodel-coding-plan" => ("BigModel", "BigModel plan"),
        "zai-coding-plan" => ("Z.AI", "Z.AI plan"),
        "bigmodel-start-plan" => ("BigModel Start Plan", "BigModel plan"),
        "zai-start-plan" => ("Z.AI Start Plan", "Z.AI plan"),
        _ => ("ChatGPT", "ChatGPT plan"),
    };
    let mut items = vec![detail(
        plan_label,
        usage.plan.unwrap_or_else(|| "Not reported".into()),
    )];
    if usage.limits.is_empty() {
        items.push(detail("Limits", "Not reported"));
    }
    for limit in usage.limits {
        let name = limit.name.as_deref().unwrap_or(&limit.id);
        let name = if limit.id == "codex" { "Codex" } else { name };
        let heading = if limit.id == "codex" || limit.model.is_some() {
            Text::template("{0} quota", vec![Text::literal(name)])
        } else {
            Text::from(name)
        };
        items.push(ListSelectionItem::new(heading).as_section_divider());
        // Display names and model IDs may differ only in casing; retain a model
        // row when it adds information, such as the model covered by gpt-reserve.
        if let Some(model) = limit.model
            && !name.eq_ignore_ascii_case(&model)
        {
            items.push(detail("Model", model));
        }
        if limit.limit_reached == Some(true) {
            items.push(detail("Availability", "Limit reached"));
        } else if limit.allowed == Some(false) {
            items.push(detail("Availability", "Unavailable"));
        }
        if limit.primary.is_none() && limit.secondary.is_none() {
            items.push(detail("Windows", "Not reported"));
        }
        for window in [limit.primary, limit.secondary].into_iter().flatten() {
            items.push(window_item(&window));
            let reset = window
                .resets_at
                .and_then(|seconds| i64::try_from(seconds).ok())
                .and_then(|seconds| DateTime::from_timestamp(seconds, 0))
                .map(|time| time.format("%Y-%m-%d %H:%M UTC").to_string())
                .unwrap_or_else(|| "Not reported".into());
            items.push(detail("Resets", reset));
        }
    }
    if provider == "ChatGPT" {
        let credits = match usage.credits {
            None => "Not reported".into(),
            Some(credits) if credits.unlimited => "Unlimited".into(),
            Some(credits) => match credits.balance {
                Some(balance) => balance,
                None if credits.has_credits => "Available; balance not reported".into(),
                None => "No credits available".into(),
            },
        };
        items.push(detail("Credits", credits));
    }
    ListSelectionGroup::new(provider, items)
}

fn window_item(window: &AccountRateLimitWindowDto) -> ListSelectionItem {
    let mut seconds = window.window_seconds;
    let mut duration = Vec::new();
    for (unit, suffix) in [(86400, "d"), (3600, "h"), (60, "m"), (1, "s")] {
        if seconds >= unit {
            duration.push(format!("{}{suffix}", seconds / unit));
            seconds %= unit;
        }
    }
    let label = if duration.is_empty() {
        "Window".into()
    } else {
        format!("{} window", duration.join(" "))
    };
    detail(
        &label,
        format!(
            "{}% left ({}% used)",
            100_u32.saturating_sub(window.used_percent),
            window.used_percent
        ),
    )
}

fn detail(label: &str, value: impl Into<String>) -> ListSelectionItem {
    ListSelectionItem::new(label).with_description(value)
}

fn xai_choices(
    plan: Option<String>,
    usage: ash_app_server_protocol::protocol::account::AccountXaiUsageDto,
) -> ListSelectionGroup {
    let mut items = vec![detail(
        "xAI plan",
        plan.unwrap_or_else(|| "Not reported".into()),
    )];
    items.push(detail(
        "Access",
        match usage.allowed {
            Some(true) => "Available",
            Some(false) => "Unavailable",
            None => "Not reported",
        },
    ));
    if let Some(message) = usage.message {
        items.push(detail("Status", message));
    }
    items.push(detail(
        "Credits used",
        usage
            .used_percent
            .map(|value| format!("{value}%"))
            .unwrap_or_else(|| "Not reported".into()),
    ));
    items.push(detail(
        "Period",
        match usage.period_type.as_deref() {
            Some("USAGE_PERIOD_TYPE_WEEKLY") => "Weekly",
            Some("USAGE_PERIOD_TYPE_MONTHLY") => "Monthly",
            Some(value) => value,
            None => "Not reported",
        },
    ));
    items.push(detail(
        "Resets",
        usage.period_end.unwrap_or_else(|| "Not reported".into()),
    ));
    for (label, cents) in [
        ("Prepaid", usage.prepaid_cents),
        ("On-demand used", usage.on_demand_used_cents),
        ("On-demand cap", usage.on_demand_cap_cents),
    ] {
        items.push(detail(
            label,
            cents
                .map(|value| dollars(&value))
                .unwrap_or_else(|| "Not reported".into()),
        ));
    }
    ListSelectionGroup::new("xAI", items)
}

// The backend supplies canonical integer cents; format decimal USD without floating point.
fn dollars(cents: &str) -> String {
    let (sign, digits) = match cents.strip_prefix('-') {
        Some(digits) => ("-", digits),
        None => ("", cents),
    };
    let amount = match digits.len() {
        1 => format!("0.0{digits}"),
        2 => format!("0.{digits}"),
        _ => {
            let (whole, fraction) = digits.split_at(digits.len() - 2);
            format!("{whole}.{fraction}")
        }
    };
    format!("USD {sign}{amount}")
}
