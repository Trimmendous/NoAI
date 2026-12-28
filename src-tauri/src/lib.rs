mod adapters;
mod admission;
mod chat_commands;
mod chat_windows;
mod control;
mod custom_limits;
mod daemon;
mod digest;
mod engine;
mod harness;
mod holidays;
mod ipc;
mod local_metrics;
mod local_sessions;
#[cfg(test)]
mod offline_probe;
mod platform;
mod pricing;
mod plugins;
mod privacy;
mod projects;
mod providers;
mod rate_gate;
mod runtime;
mod scheduled_tasks;
mod scheduler;
mod storage;
mod summaries;
mod tour;
mod updater;
mod worktrees;

use tauri::Manager;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
};

pub fn run() {
    // Before any webview starts: native spelling underlines in chat boxes.
    crate::platform::enable_spellcheck();
    tauri::Builder::default()
        // Plugin pages and files: noaiplugin://localhost/<id>/<file>
        .register_uri_scheme_protocol("noaiplugin", |_context, request| {
            crate::plugins::respond(request.uri().path())
        })
        .setup(|app| {
            crate::platform::install_find_menu(app.handle())?;
            ipc::ensure_started(app.handle()).map_err(std::io::Error::other)?;
            // Clicking a notification brings the main window forward on its page.
            let handle = app.handle().clone();
            crate::platform::on_notification_click(move |target| {
                use tauri::Emitter;
                let app = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.unminimize();
                        let _ = window.show();
                        let _ = window.set_focus();
                        let _ = window.emit("noai:notification-click", target);
                    }
                });
            });
            let show = MenuItem::with_id(app, "show", "Show Noai", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Noai", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Noai")
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            runtime::runtime_status,
            harness::releases::check_cli_releases,
            harness::releases::update_installed_cli,
            runtime::load_workspace,
            runtime::save_workspace,
            runtime::choose_project,
            projects::ensure_project,
            runtime::start_run,
            runtime::cancel_run,
            runtime::respond_approval,
            runtime::get_resume_jobs,
            runtime::cancel_resume_job,
            runtime::retry_resume_job,
            runtime::set_background_mode,
            runtime::connect_events,
            runtime::get_active_runs,
            runtime::get_activity_metrics,
            local_sessions::list_local_sessions,
            local_sessions::get_local_session,
            local_sessions::find_local_session,
            runtime::open_working_directory,
            runtime::print_page,
            updater::check_for_update,
            updater::install_update,
            updater::list_releases,
            updater::notify_user,
            updater::notification_state,
            updater::open_notification_settings,
            runtime::get_job_instructions,
            runtime::set_job_instructions,
            runtime::list_scheduled_tasks,
            runtime::create_scheduled_task,
            runtime::edit_scheduled_task,
            runtime::cancel_scheduled_task,
            runtime::stop_scheduled_run,
            runtime::pause_scheduled_task,
            runtime::resume_scheduled_task,
            runtime::retry_scheduled_task,
            runtime::open_web_link,
            runtime::get_automation,
            runtime::get_custom_limits,
            runtime::set_custom_limits,
            runtime::reset_custom_limit,
            runtime::set_automation,
            runtime::get_rate_gates,
            runtime::set_rate_gate,
            runtime::list_changes,
            runtime::change_diff,
            runtime::read_summary,
            runtime::review_change,
            runtime::list_plugins,
            runtime::set_plugin_enabled,
            runtime::create_example_plugin,
            runtime::install_bundled_plugin,
            runtime::delete_plugin,
            runtime::open_plugins_folder,
            chat_commands::can_run_chat_commands,
            chat_commands::run_chat_command,
            chat_commands::type_into_chat_command,
            chat_commands::stop_chat_command,
            chat_windows::open_chat_window,
            chat_windows::focus_chat_window,
            chat_windows::close_chat_window,
            chat_windows::open_summary_window,
            runtime::get_wake_status,
            runtime::set_wake_for_jobs,
            runtime::get_digest,
            runtime::set_digest,
            runtime::run_digest_now,
            runtime::get_scheduled_task_runs,
            runtime::set_scheduled_task_auto_resume,
            providers::get_provider_usage,
            providers::get_harness_models,
            harness::commands::get_agent_commands,
            pricing::get_model_prices,
            tour::get_tour,
            tour::set_tour,
            tour::reset_tour,
            privacy::privacy_footprint,
            privacy::erase_noai_data,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Noai")
        .run(|_, _| {});
}

pub fn run_daemon() -> Result<(), String> {
    daemon::run()
}
