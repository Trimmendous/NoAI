//! US federal holidays (5 U.S.C. 6103), worked out from the rules rather than
//! a list, so every year is covered. A holiday on a Saturday is observed the
//! Friday before and one on a Sunday the Monday after; both the date itself
//! and the observed day count.

use chrono::{Datelike, Duration, NaiveDate, Weekday};

/// The `nth` (1-based) `weekday` of a month; `nth == 0` means the last one.
fn nth_weekday(year: i32, month: u32, weekday: Weekday, nth: u32) -> Option<NaiveDate> {
    if nth == 0 {
        let next = if month == 12 {
            NaiveDate::from_ymd_opt(year + 1, 1, 1)?
        } else {
            NaiveDate::from_ymd_opt(year, month + 1, 1)?
        };
        let mut day = next - Duration::days(1);
        while day.weekday() != weekday {
            day -= Duration::days(1);
        }
        return Some(day);
    }
    NaiveDate::from_weekday_of_month_opt(year, month, weekday, nth as u8)
}

/// The day a fixed-date holiday is observed on.
fn observed(day: NaiveDate) -> NaiveDate {
    match day.weekday() {
        Weekday::Sat => day - Duration::days(1),
        Weekday::Sun => day + Duration::days(1),
        _ => day,
    }
}

/// `(date, name)` for each holiday of `year`, observed days included.
pub fn us_federal(year: i32) -> Vec<(NaiveDate, &'static str)> {
    let fixed = [
        (1, 1, "New Year's Day"),
        (6, 19, "Juneteenth"),
        (7, 4, "Independence Day"),
        (11, 11, "Veterans Day"),
        (12, 25, "Christmas Day"),
    ];
    let floating = [
        (1, Weekday::Mon, 3, "Martin Luther King Jr. Day"),
        (2, Weekday::Mon, 3, "Washington's Birthday"),
        (5, Weekday::Mon, 0, "Memorial Day"),
        (9, Weekday::Mon, 1, "Labor Day"),
        (10, Weekday::Mon, 2, "Columbus Day"),
        (11, Weekday::Thu, 4, "Thanksgiving Day"),
    ];
    let mut days = Vec::new();
    for (month, day, name) in fixed {
        if let Some(date) = NaiveDate::from_ymd_opt(year, month, day) {
            days.push((date, name));
            if observed(date) != date {
                days.push((observed(date), name));
            }
        }
    }
    days.extend(
        floating
            .into_iter()
            .filter_map(|(month, weekday, nth, name)| {
                Some((nth_weekday(year, month, weekday, nth)?, name))
            }),
    );
    days.sort();
    days
}

/// The holiday on `date`, if any (next year's New Year's Day can be observed on 31 December).
pub fn us_federal_on(date: NaiveDate) -> Option<&'static str> {
    [date.year(), date.year() + 1]
        .into_iter()
        .flat_map(us_federal)
        .find(|(day, _)| *day == date)
        .map(|(_, name)| name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).unwrap()
    }

    #[test]
    fn holidays_follow_the_federal_rules() {
        assert_eq!(
            us_federal_on(day(2026, 1, 19)),
            Some("Martin Luther King Jr. Day")
        );
        assert_eq!(us_federal_on(day(2026, 5, 25)), Some("Memorial Day"));
        assert_eq!(us_federal_on(day(2026, 9, 7)), Some("Labor Day"));
        assert_eq!(us_federal_on(day(2026, 10, 12)), Some("Columbus Day"));
        assert_eq!(us_federal_on(day(2026, 11, 26)), Some("Thanksgiving Day"));
        assert_eq!(us_federal_on(day(2026, 12, 25)), Some("Christmas Day"));
        assert_eq!(us_federal_on(day(2026, 12, 24)), None);
        // Saturday 4 July 2026 is observed on Friday the 3rd.
        assert_eq!(us_federal_on(day(2026, 7, 3)), Some("Independence Day"));
        assert_eq!(us_federal_on(day(2026, 7, 4)), Some("Independence Day"));
        // Saturday 1 January 2028 is observed on Friday 31 December 2027.
        assert_eq!(us_federal_on(day(2027, 12, 31)), Some("New Year's Day"));
        // Sunday 19 June 2033 is observed on Monday the 20th.
        assert_eq!(us_federal_on(day(2033, 6, 20)), Some("Juneteenth"));
        assert_eq!(
            us_federal(2026)
                .iter()
                .filter(|(d, _)| d.year() == 2026)
                .count(),
            12
        );
    }
}
