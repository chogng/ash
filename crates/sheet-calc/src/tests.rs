use crate::Area;
use crate::Functions;
use crate::Result;
use crate::Sheet;
use crate::Value;
use crate::view;
use crate::wire::Batch;
use std::cell::Cell;

#[derive(Default)]
struct Catalog(Cell<usize>);

impl Functions for Catalog {
    fn validate(&self, name: &str, _: usize) -> Result<()> {
        match name {
            "IF" | "IFERROR" | "PROBE" | "XLOOKUP" | "COUNTIF" | "COUNTIFS" | "VAR.S"
            | "CORREL" => Ok(()),
            _ => Err("#NAME?".into()),
        }
    }
    fn call(&self, name: &str, args: &[Value]) -> Result<Value> {
        assert_eq!(name, "PROBE");
        self.0.set(self.0.get() + 1);
        Ok(args[0].clone())
    }
}

fn words(values: &[u32]) -> Vec<u8> {
    values.iter().flat_map(|v| v.to_le_bytes()).collect()
}

fn packet(rows: u32, cols: u32, values: &[&str]) -> Vec<u8> {
    let mut bytes = words(&[0x31574853, 1, rows, cols, 0, 0, cols, rows * cols]);
    bytes.extend(displayed(values));
    bytes
}

fn displayed(values: &[&str]) -> Vec<u8> {
    let mut bytes = Vec::new();
    for value in values {
        bytes.extend((value.len() as u32).to_le_bytes());
        bytes.extend(value.as_bytes());
    }
    bytes
}

#[test]
fn sheet_view_masks_use_displayed_numbers_and_ignore_empty_duplicates() {
    let cells = displayed(&[
        "", "", "0.25", "25%", "2.5e-1", "Green", "GREEN", "-0", "0", "#N/A",
    ]);
    let mask = |kind| view::condition_mask(&cells, kind, "", "").unwrap();
    assert_eq!(
        view::numeric_bounds([0., f64::NAN, 0.25].into_iter()),
        [0., 0.25]
    );
    assert_eq!(mask("duplicate"), [0, 0, 1, 1, 1, 1, 1, 1, 1, 0]);
    assert_eq!(mask("maximum"), [0, 0, 1, 1, 1, 0, 0, 0, 0, 0]);
    assert_eq!(mask("minimum"), [0, 0, 0, 0, 0, 0, 0, 1, 1, 0]);
    assert_eq!(mask("error"), [0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    let between = view::Predicate::new("between", "10%", "25%").unwrap();
    assert!(between.matches("0.25"));
    assert!(!between.matches("26%"));
    assert!(
        !view::Predicate::new("notContains", "red", "")
            .unwrap()
            .matches("")
    );
    assert!(
        view::Predicate::new("equal", "2e2", "")
            .unwrap()
            .matches("200")
    );
    assert!(
        !view::Predicate::new("greater", "0", "")
            .unwrap()
            .matches("Infinity")
    );
}

#[test]
fn sheet_view_intersects_filters_without_narrowing_aggregate_inputs() {
    let mut order = view::RowOrder::new(5).unwrap();
    let values = displayed(&["", "3", "12", "12", "30"]);
    order
        .filter(
            &displayed(&["Go", "go", "go", "", "go"]),
            "contains",
            "GO",
            "",
        )
        .unwrap();
    assert_eq!(order.rows(), [0, 1, 2, 4]);
    assert_eq!(order.sort(&values, true).unwrap(), 0..0);
    assert_eq!(order.rows(), [4, 2, 1, 0]);
    order.filter(&values, "duplicate", "", "").unwrap();
    assert_eq!(order.rows(), [2]);
}

#[test]
fn sheet_view_rejects_invalid_packets_without_changing_the_order() {
    let mut order = view::RowOrder::new(2).unwrap();
    let values = displayed(&["a", "b"]);
    assert!(view::RowOrder::new(crate::LIMIT + 1).is_err());
    assert!(order.sort(&values[..5], false).is_err());
    assert!(order.filter(&values[..5], "blank", "", "").is_err());
    assert!(order.filter(&values, "other", "", "").is_err());
    assert!(order.filter(&values, "less", "", "").is_err());
    assert!(order.filter(&values[..8], "blank", "", "").is_err());
    assert!(order.filter(&[1, 0, 0, 0, 255], "blank", "", "").is_err());
    assert!(order.filter(&[0, 0, 0, 128], "blank", "", "").is_err());
    assert_eq!(order.rows(), [0, 1]);
}

#[test]
fn sheet_view_groups_text_for_localized_sort_and_keeps_blanks_last() {
    let values = displayed(&["", "item 2", "20%", "item 10", "-1", "0.2", ""]);
    let mut order = view::RowOrder::new(7).unwrap();
    assert_eq!(order.sort(&values, false).unwrap(), 3..5);
    assert_eq!(order.rows(), [4, 2, 5, 1, 3, 0, 6]);
    assert_eq!(order.sort(&values, true).unwrap(), 0..2);
    assert_eq!(order.rows(), [1, 3, 2, 5, 4, 0, 6]);
}

fn edit(rows: u32, cols: u32, index: u32, text: &str) -> Vec<u8> {
    let mut bytes = words(&[
        0x31574853,
        3,
        rows,
        cols,
        0,
        0,
        0,
        1,
        index,
        text.len() as u32,
    ]);
    bytes.extend(text.as_bytes());
    bytes
}

fn calculate(sheet: &mut Sheet, catalog: &dyn Functions, bytes: Vec<u8>) -> Vec<u8> {
    sheet.begin(&bytes, catalog).unwrap();
    while !sheet.step(catalog, 1) {}
    sheet.finish().unwrap()
}

fn number(delta: &[u8], index: u32, expected: f64) {
    assert_eq!(delta.len(), 28);
    assert_eq!(delta[4..8], 2u32.to_le_bytes());
    assert_eq!(delta[16..20], index.to_le_bytes());
    assert_eq!(delta[20..], expected.to_le_bytes());
}

#[test]
fn statistics_track_edits_and_ignore_text_in_variance() {
    let mut sheet = Sheet::default();
    let catalog = Catalog::default();
    let open = packet(
        1,
        5,
        &[
            "1000000000001",
            "1000000000002",
            "1000000000003",
            "text",
            "=VAR.S(A1:D1)",
        ],
    );
    number(&calculate(&mut sheet, &catalog, open), 4, 1.);
    number(
        &calculate(&mut sheet, &catalog, edit(1, 5, 1, "1000000000004")),
        4,
        7. / 3.,
    );
    number(
        &calculate(&mut sheet, &catalog, edit(1, 5, 4, "=CORREL(A1:B1,B1:C1)")),
        4,
        -1.,
    );
}

#[test]
fn switching_branches_detaches_the_old_dependency() {
    let mut sheet = Sheet::default();
    let f = Catalog::default();
    let reply = calculate(
        &mut sheet,
        &f,
        packet(1, 4, &["1", "2", "3", "=PROBE(IF(A1,B1,C1))"]),
    );
    number(&reply, 3, 2.);
    number(&calculate(&mut sheet, &f, edit(1, 4, 0, "0")), 3, 3.);
    assert_eq!(calculate(&mut sheet, &f, edit(1, 4, 1, "6")).len(), 16);
    assert_eq!(f.0.get(), 2);
    number(&calculate(&mut sheet, &f, edit(1, 4, 2, "9")), 3, 9.);
    assert_eq!(
        calculate(&mut sheet, &f, edit(1, 4, 3, ""))[16..],
        words(&[3, 0])
    );
    assert_eq!(calculate(&mut sheet, &f, edit(1, 4, 2, "8")).len(), 16);
    assert_eq!(f.0.get(), 3);
}

#[test]
fn ranges_cross_growth_and_names_survive_reindexing() {
    let mut sheet = Sheet::default();
    let f = Catalog::default();
    sheet.names.insert(
        "销量".into(),
        Area {
            top: 0,
            bottom: 2,
            left: 0,
            right: 0,
        },
    );
    number(
        &calculate(
            &mut sheet,
            &f,
            packet(2, 2, &["2", "", "4", "=LET(x,销量,SUM(x))"]),
        ),
        3,
        6.,
    );
    number(&calculate(&mut sheet, &f, edit(3, 3, 6, "8")), 4, 14.);
    number(&calculate(&mut sheet, &f, edit(3, 3, 0, "3")), 4, 15.);
    assert_eq!(calculate(&mut sheet, &f, edit(3, 3, 8, "9")).len(), 16);
}

#[test]
fn cycles_propagate_and_edited_inputs_restore_the_chain() {
    let mut sheet = Sheet::default();
    let f = Catalog::default();
    let reply = calculate(&mut sheet, &f, packet(1, 2, &["=IFERROR(B1,1)", "=A1"]));
    assert_eq!(reply.windows(7).filter(|v| *v == b"#CYCLE!").count(), 2);
    let reply = calculate(&mut sheet, &f, edit(1, 2, 1, "7"));
    assert_eq!(reply[16..32], words(&[1, 0, 0, 4]));
    assert_eq!(reply[32..], 7f64.to_le_bytes());
    number(
        &calculate(&mut sheet, &f, edit(1, 2, 0, "=IFERROR(1/0,5)")),
        0,
        5.,
    );
}

#[test]
fn pending_batches_are_exclusive_and_dense_numbers_use_a_stride() {
    let mut sheet = Sheet::default();
    let f = Catalog::default();
    let input = packet(3, 2, &["1", "=A1*2", "2", "=A2*2", "3", "=A3*2"]);
    sheet.begin(&input, &f).unwrap();
    assert!(!sheet.step(&f, 1));
    assert!(sheet.finish().is_err());
    assert!(sheet.begin(&input, &f).is_err());
    assert!(sheet.step(&f, 10));
    let reply = sheet.finish().unwrap();
    assert_eq!(reply[..24], words(&[0x31574853, 1, 3, 2, 1, 2]));
    assert_eq!(reply.len(), 48);
    assert_eq!(calculate(&mut sheet, &f, input).len(), 16);
}

#[test]
fn shared_columns_apply_ordered_overrides_before_building_dependencies() {
    fn snapshot(overrides: &[(u32, &str)]) -> Vec<u8> {
        let mut bytes = words(&[
            0x31574853, 7, 3, 2, 0, 0, 2, 6, 0x80000000, 1, 2, 3, 0x80000005,
        ]);
        bytes.extend(b"=A1*2");
        bytes.extend((overrides.len() as u32).to_le_bytes());
        for &(key, raw) in overrides {
            bytes.extend(words(&[key, raw.len() as u32]));
            bytes.extend(raw.as_bytes());
        }
        bytes
    }
    let f = Catalog::default();
    let mut sheet = Sheet::default();
    let data = snapshot(&[(1, "=A3+4"), (3, "fixed")]);
    assert_eq!(
        calculate(&mut sheet, &f, data.clone()),
        calculate(
            &mut Sheet::default(),
            &f,
            packet(3, 2, &["1", "=A3+4", "2", "fixed", "3", "=A3*2"])
        )
    );
    assert_eq!(calculate(&mut sheet, &f, edit(3, 2, 0, "5")).len(), 16);
    number(&calculate(&mut sheet, &f, edit(3, 2, 1, "=A1+1")), 1, 6.);
    number(&calculate(&mut sheet, &f, edit(3, 2, 4, "4")), 5, 8.);
    for bad in [
        snapshot(&[]),
        snapshot(&[(0, "1")]),
        snapshot(&[(7, "1")]),
        snapshot(&[(1, "1"), (1, "2")]),
        snapshot(&[(3, "1"), (1, "2")]),
        data[..data.len() - 1].to_vec(),
    ] {
        assert!(Batch::new(&bad).is_err());
    }
}

#[test]
fn malformed_or_unbounded_batches_are_rejected() {
    for header in [
        [0, 1, 1, 1, 0, 0, 1, 1],
        [0x31574853, 1, 262145, 1, 0, 0, 1, 262145],
        [0x31574853, 2, 1, 4, 0, 0, 1, 4],
        [0x31574853, 2, 1, 4, 0, 4, 1, 1],
        [0x31574853, 2, 1, 1, 0, 0, 0, 1],
    ] {
        assert!(Batch::new(&words(&header)).is_err());
    }
    let f = Catalog::default();
    for bad in [
        edit(1, 1, 0, "2"),
        edit(1, 1, 1, "3"),
        packet(2, 1, &["1"]),
        packet(1, 1, &["1", "2"]),
    ] {
        assert!(Sheet::default().begin(&bad, &f).is_err());
    }
}

#[test]
fn annuities_use_periodic_rates_and_preserve_payment_timing() {
    use crate::Value::Number;
    use crate::functions::evaluate;

    let calc = |name: &str, args: &[f64]| {
        let args = args.iter().copied().map(Number).collect::<Vec<_>>();
        let Some(Ok(Number(value))) = evaluate(name, &args) else {
            panic!("Expected a native result for {name}");
        };
        value
    };
    let rate = 0.08 / 12.;
    let payment = calc("PMT", &[rate, 10., 10000.]);
    assert!((payment + 1037.03208935915).abs() < 1e-10);
    let advance = calc("PMT", &[rate, 10., 10000., 0., 1.]);
    assert!((advance + 1030.16432717797).abs() < 1e-10);
    assert_eq!(calc("PMT", &[0., 2.5, 100., 25.]), -50.);
    assert_eq!(calc("IPMT", &[rate, 1., 10., 10000., 0., 1.]), 0.);
    assert_eq!(calc("PPMT", &[rate, 1., 10., 10000., 0., 1.]), advance);
    for rate in [0., 1e-15, -0.01, 0.01] {
        let pmt = calc("PMT", &[rate, 36., 1000., -50., 1.]);
        assert!((calc("PV", &[rate, 36., pmt, -50., 1.]) - 1000.).abs() < 1e-10);
        assert!((calc("FV", &[rate, 36., pmt, 1000., 1.]) + 50.).abs() < 1e-10);
    }
}

#[test]
fn normal_probabilities_preserve_small_tails_and_reject_invalid_deviations() {
    use crate::Value::Bool;
    use crate::Value::Number;
    use crate::functions::evaluate;

    for (name, args, expected) in [
        ("NORM.DIST", vec![42., 40., 1.5, 1.], 0.9087887802741321),
        ("NORMDIST", vec![42., 40., 1.5, 0.], 0.10934004978399577),
        ("NORM.S.DIST", vec![-10., 1.], 7.61985302416047e-24),
        ("NORMSDIST", vec![0.], 0.5),
        ("ERFC", vec![10.], 2.088487583762545e-45),
    ] {
        let args = args.into_iter().map(Number).collect::<Vec<_>>();
        let Some(Ok(Number(actual))) = evaluate(name, &args) else {
            panic!("Expected a native result for {name}");
        };
        assert!((actual / expected - 1.).abs() < 2e-14, "{name}: {actual}");
    }
    for sd in [0., -1.] {
        assert_eq!(
            evaluate(
                "NORM.DIST",
                &[Number(1.), Number(0.), Number(sd), Bool(true)]
            ),
            Some(Err("#NUM!".into())),
        );
    }
}

#[test]
fn inverse_distributions_round_trip_including_small_right_tails() {
    use crate::Value::Number;
    use crate::functions::native;
    let calculate = |name: &str, args: &[f64]| {
        let args = args.iter().copied().map(Number).collect::<Vec<_>>();
        let Some(Ok(Number(n))) = native(name, &args) else {
            panic!("{name}");
        };
        n
    };
    for p in [1e-20, 0.01, 0.5, 0.95] {
        for (inv, dist, parameters) in [
            ("CHIINV", "CHIDIST", &[4.][..]),
            ("FINV", "FDIST", &[6., 4.][..]),
            ("TINV", "T.DIST.2T", &[5.][..]),
        ] {
            let mut args = vec![p];
            args.extend_from_slice(parameters);
            args[0] = calculate(inv, &args);
            let actual = calculate(dist, &args);
            assert!((actual / p - 1.).abs() < 1e-10, "{dist} at {p}: {actual}");
        }
    }
    assert!((calculate("BINOM.DIST.RANGE", &[4., 0.5, 1., 3.]) - 14. / 16.).abs() < 1e-14);
    assert_eq!(calculate("GAMMA.DIST", &[1e300, 2., 1e-100, 1.]), 1.);
    assert_eq!(calculate("GAMMA.DIST", &[1e-300, 2., 1e100, 1.]), 0.);
    let gamma = calculate("GAMMA.INV", &[0.8, 3., 5.]);
    assert!((calculate("GAMMA.DIST", &[gamma, 3., 5., 1.]) - 0.8).abs() < 1e-12);
    for (name, values) in [
        ("T.INV", vec![1.1, 4.]),
        ("BETA.INV", vec![-1., 1., 2.]),
        ("GAMMA.INV", vec![1.1, 1., 2.]),
        ("T.DIST.2T", vec![-1., 4.]),
        ("NORM.S.INV", vec![0.]),
        ("BINOM.DIST", vec![5., 4., 0.5, 0.]),
    ] {
        let args = values.into_iter().map(Number).collect::<Vec<_>>();
        assert_eq!(native(name, &args), Some(Err("#NUM!".into())), "{name}");
    }
}

#[test]
fn coupon_schedules_and_yields_round_trip_for_each_day_count() {
    use crate::Value::Number;
    use crate::functions::native;
    let bond = |name: &str, maturity: f64, value: f64, freq: f64, basis: f64| {
        let args = [45000., maturity, 0.05, value, 100., freq, basis].map(Number);
        let Some(Ok(Number(n))) = native(name, &args) else {
            panic!("{name}");
        };
        n
    };
    for maturity in [45030., 47900.] {
        for freq in [1., 2., 4.] {
            for basis in [0., 1., 2., 3., 4.] {
                let price = bond("PRICE", maturity, 0.065, freq, basis);
                let rate = bond("YIELD", maturity, price, freq, basis);
                assert!((rate - 0.065).abs() < 1e-12, "{maturity}, {freq}, {basis}");
            }
        }
    }
    for (name, args, error) in [
        ("DOLLARDE", vec![2., 0.5], "#DIV/0!"),
        ("COUPDAYS", vec![45000., 46000., 3.], "#NUM!"),
        ("COUPNUM", vec![45000., 44000., 1.], "#NUM!"),
        ("CUMIPMT", vec![0.05, 10., 1000., 1., 11., 0.], "#NUM!"),
        ("VDB", vec![10., 0., 3., 1., 4.], "#NUM!"),
        ("RATE", vec![1., 0., 0.], "#NUM!"),
    ] {
        let args = args.into_iter().map(Number).collect::<Vec<_>>();
        assert_eq!(native(name, &args), Some(Err(error.into())), "{name}");
    }
}

#[test]
fn decimal_rounding_and_fixed_display_share_excel_tie_rules() {
    use crate::Value::Number;
    use crate::Value::Text;
    use crate::functions::evaluate;

    for (input, places, expected) in [
        (1.005, 2., 1.01),
        (-1.255, 2., -1.26),
        (-150., -2., -200.),
        (0.49999999999999994, 0., 0.),
        (12.5, 0., 13.),
    ] {
        assert_eq!(
            evaluate("ROUND", &[Number(input), Number(places)]),
            Some(Ok(Number(expected)))
        );
    }
    for (input, pattern, expected) in [
        (1.005, "0.00", "1.01"),
        (1.125, "0.00", "1.13"),
        (-1234.875, "$#,##0.00", "-$1,234.88"),
        (0.125, "0%", "13%"),
        (0., "0.000", "0.000"),
    ] {
        assert_eq!(
            evaluate("TEXT", &[Number(input), Text(pattern.into())]),
            Some(Ok(Text(expected.into())))
        );
    }
}

#[test]
fn native_calls_keep_range_dependencies_and_short_circuit_unused_branches() {
    struct NativeOnly;
    impl Functions for NativeOnly {
        fn validate(&self, _: &str, _: usize) -> Result<()> {
            Ok(())
        }
        fn call(&self, name: &str, _: &[Value]) -> Result<Value> {
            panic!("Unexpected host call for {name}")
        }
    }
    let mut sheet = Sheet::default();
    let input = packet(
        3,
        3,
        &[
            "2",
            "east",
            "=IF(AND(A1>0,NOT(A2=0)),ROUND(SUMIF(B1:B3,\"east\",A1:A3)/3,2),PROBE())",
            "3",
            "west",
            "=XLOOKUP(\"west\",B1:B3,A1:A3)",
            "6",
            "east",
            "=COUNTIFS(A1:A3,\">2\",B1:B3,\"east\")",
        ],
    );
    let mut run = |packet: Vec<u8>| {
        sheet.begin(&packet, &NativeOnly).unwrap();
        while !sheet.step(&NativeOnly, 1) {}
        sheet.finish().unwrap()
    };
    let delta = run(input);
    assert_eq!(
        delta[24..],
        [2.67f64, 3., 1.]
            .into_iter()
            .flat_map(f64::to_le_bytes)
            .collect::<Vec<_>>()
    );
    number(&run(edit(3, 3, 3, "5")), 5, 5.);
    number(&run(edit(3, 3, 6, "10")), 2, 4.);
    assert_eq!(run(edit(3, 3, 6, "10")).len(), 16);
}

#[test]
fn dates_normalize_months_and_follow_serial_calendar_boundaries() {
    use crate::Value::Number;
    let evaluate =
        |name: &str, args: &[Value]| Some(crate::functions::eager(&Catalog::default(), name, args));
    for (year, month, day, serial) in [
        (1900., 1., 1., 1.),
        (1900., 2., 28., 59.),
        (1900., 2., 29., 60.),
        (1900., 3., 1., 61.),
        (1970., 1., 1., 25569.),
        (2024., 2., 1., 45323.),
        (9999., 12., 31., 2958465.),
    ] {
        assert_eq!(
            evaluate("DATE", &[Number(year), Number(month), Number(day)]),
            Some(Ok(Number(serial)))
        );
        for (field, want) in [("YEAR", year), ("MONTH", month), ("DAY", day)] {
            assert_eq!(evaluate(field, &[Number(serial)]), Some(Ok(Number(want))));
        }
    }
    assert_eq!(
        evaluate("DATE", &[Number(2023.), Number(14.), Number(1.)]),
        Some(Ok(Number(45323.)))
    );
    assert_eq!(evaluate("MONTH", &[Number(60.)]), Some(Ok(Number(2.))));
    assert_eq!(evaluate("YEAR", &[Number(-1.)]), Some(Err("#NUM!".into())));
}

#[test]
fn reverse_lookup_tracks_duplicates_key_changes_and_result_edits() {
    let mut sheet = Sheet::default();
    let f = Catalog::default();
    let input = (1..=300).map(|i| i.to_string()).collect::<Vec<_>>();
    let mut cells = input.iter().map(String::as_str).collect::<Vec<_>>();
    cells.extend_from_within(..);
    cells.push("=XLOOKUP(42,A1:A300,A301:A600,0,0,-1)");
    number(&calculate(&mut sheet, &f, packet(601, 1, &cells)), 600, 42.);
    let mut apply = |key, value| calculate(&mut sheet, &f, edit(601, 1, key, value));
    number(&apply(299, "42"), 600, 300.);
    assert_eq!(apply(298, "42").len(), 16);
    number(&apply(299, "300"), 600, 299.);
    number(&apply(598, "8"), 600, 8.);
    number(&apply(298, "299"), 600, 42.);
    number(&apply(41, "0"), 600, 0.);
    assert!(apply(9, "=1/0").windows(7).any(|s| s == b"#DIV/0!"));
    let restored = apply(9, "42");
    assert_eq!(restored[16..32], words(&[9, 0, 600, 4]));
    assert_eq!(restored[32..], 10f64.to_le_bytes());
}

#[test]
fn replacing_all_literals_invalidates_cached_formula_ranges() {
    let mut sheet = Sheet::default();
    let f = Catalog::default();
    let mut cells = vec!["=A1"; 257];
    cells[..33].fill("1");
    cells[256] = "=COUNTIF(A1:A256,1)";
    let first = calculate(&mut sheet, &f, packet(257, 1, &cells));
    assert_eq!(&first[first.len() - 8..], &256f64.to_le_bytes());
    let mut patch = words(&[0x31574853, 4, 257, 1, 0, 0, 1, 33]);
    patch.extend(2f64.to_le_bytes().repeat(33));
    let updated = calculate(&mut sheet, &f, patch);
    assert_eq!(updated.len(), first.len());
    assert_eq!(&updated[updated.len() - 8..], &0f64.to_le_bytes());
}

#[test]
fn repeated_cached_arguments_still_consume_the_formula_read_budget() {
    let mut sheet = Sheet::default();
    let f = Catalog::default();
    let mut cells = vec!["1"; 90_000];
    cells
        .push("=COUNTIFS(A1:A90000,1,A1:A90000,1,A1:A90000,1,A1:A90000,1,A1:A90000,1,A1:A90000,1)");
    let reply = calculate(&mut sheet, &f, packet(90_001, 1, &cells));
    assert!(reply.ends_with(b"#NUM!"));
}

#[test]
fn shared_programs_parse_once_and_patch_only_the_active_dependencies() {
    struct Counter {
        validations: Cell<usize>,
        catalog: Catalog,
    }
    impl Functions for Counter {
        fn validate(&self, name: &str, count: usize) -> Result<()> {
            self.validations.set(self.validations.get() + 1);
            self.catalog.validate(name, count)
        }
        fn call(&self, name: &str, args: &[Value]) -> Result<Value> {
            self.catalog.call(name, args)
        }
    }
    let f = Counter {
        validations: Cell::new(0),
        catalog: Catalog::default(),
    };
    let mut sheet = Sheet::default();
    let flag = 1 << 31;
    let full = |selector| {
        let formula = "=PROBE(IF(A1,B1,C1))";
        let mut bytes = words(&[
            0x31574853,
            5,
            3,
            4,
            0,
            0,
            4,
            12,
            flag,
            selector,
            selector,
            selector,
            flag,
            1,
            2,
            3,
            flag,
            4,
            5,
            6,
            flag | formula.len() as u32,
        ]);
        bytes.extend(formula.as_bytes());
        bytes
    };
    for (iteration, selector) in [1, 0].into_iter().enumerate() {
        let reply = calculate(&mut sheet, &f, full(selector));
        let expected = 3 * (iteration + 1);
        assert_eq!(reply[16..24], words(&[3, 4]));
        assert_eq!(reply[40..], (expected as f64).to_le_bytes());
        assert_eq!(f.validations.get(), 2 * (iteration + 1));
        assert_eq!(f.catalog.0.get(), expected);
    }
    // No evaluation at all for a stale edge, even if the value would be unchanged.
    assert_eq!(calculate(&mut sheet, &f, edit(3, 4, 9, "77")).len(), 16);
    assert_eq!(f.catalog.0.get(), 6);
    number(&calculate(&mut sheet, &f, edit(3, 4, 10, "88")), 11, 88.);
    assert_eq!(f.catalog.0.get(), 7);
    number(&calculate(&mut sheet, &f, edit(3, 4, 11, "=b1")), 11, 1.);
    assert_eq!(calculate(&mut sheet, &f, edit(3, 4, 10, "99")).len(), 16);
    number(&calculate(&mut sheet, &f, edit(3, 4, 1, "33")), 11, 33.);
}

#[test]
fn packed_rectangles_shift_from_their_own_top_and_patch_dependencies() {
    let mut sheet = Sheet::default();
    let f = Catalog::default();
    let mut inputs = vec![""; 12];
    inputs[0] = "=C3";
    inputs[2] = "=B4";
    calculate(&mut sheet, &f, packet(4, 3, &inputs));
    let flag = 1 << 31;
    let formula = "=PROBE(B2)";
    let mut block = words(&[
        0x31574853,
        6,
        4,
        3,
        1,
        1,
        2,
        4,
        flag,
        8,
        9,
        flag | formula.len() as u32,
    ]);
    block.extend(formula.as_bytes());
    assert!(Sheet::default().begin(&block, &f).is_err());
    calculate(&mut sheet, &f, block);
    assert_eq!(f.0.get(), 2);
    number(&calculate(&mut sheet, &f, edit(4, 3, 4, "13")), 5, 13.);
    // Changing the second input also invalidates A1 outside the copied region.
    let reply = calculate(&mut sheet, &f, edit(4, 3, 7, "17"));
    assert_eq!(reply.len(), 40);
    assert_eq!(f.0.get(), 4);
    number(&calculate(&mut sheet, &f, edit(4, 3, 10, "1")), 2, 1.);
    for invalid in [
        [0x31574853, 6, 4, 3, 3, 1, 2, 4],
        [0x31574853, 6, 4, 3, 0, 2, 2, 4],
        [0x31574853, 6, 4, 3, 0, 0, 2, 0],
    ] {
        assert!(Batch::new(&words(&invalid)).is_err());
    }
}

#[test]
fn packed_columns_require_a_full_grid_and_complete_payloads() {
    let full = [0x31574853, 5, 2, 1, 0, 0, 1, 2];
    let mut partial = full;
    partial[7] = 1;
    assert!(Batch::new(&words(&partial)).is_err());
    for suffix in [
        vec![],
        vec![1 << 31, 42],
        vec![9, 0],
        vec![4, 0],
        vec![1, 255],
    ] {
        let mut bytes = words(&full);
        bytes.extend(words(&suffix));
        assert!(Batch::new(&bytes).is_err());
    }
    let mut bytes = words(&full);
    bytes.extend(words(&[1 << 31, 0, u32::MAX, 0]));
    assert!(Sheet::default().begin(&bytes, &Catalog::default()).is_err());
}

#[test]
fn template_layout_ignores_constants_and_detects_moved_reads() {
    let parse =
        |text| crate::formula::parse(text, &Default::default(), &Catalog::default()).unwrap();
    let original = parse("IF(A1,SUM(B1:C1)*2,0)");
    assert!(original.same_reference_layout(&parse("if(a1,sum(b1:c1)+5,3)")));
    assert!(original.same_reference_layout(&parse("IF($A$1,SUM(B$1:$C1)*2,0)")));
    assert!(!original.same_reference_layout(&parse("IF(A2,SUM(B1:C1)*2,0)")));
    assert!(!original.same_reference_layout(&parse("IF(A1,SUM(B1:C2)*2,0)")));
    assert!(!original.same_reference_layout(&parse("IF(A1,SUM(B1:C1)*2,D1)")));
    assert!(matches!(parse("ZZZZ999999"), crate::formula::Expr::Read(_)));
    for bad in [
        "$$A1", "A$$1", "A1$", "$1", "AAAAA1", "A1000000", "A0", "A01", "A1B2", "A", "ß0",
    ] {
        assert!(crate::formula::parse(bad, &Default::default(), &Catalog::default()).is_err());
    }
}

#[test]
fn decimal_rounding_distinguishes_neighbors_and_scales() {
    use crate::Value::Number;
    use crate::functions::evaluate;
    use crate::functions::round;
    for (tie, places, lower, upper) in [
        (1.005_f64, 2., 1., 1.01),
        (125., -1., 120., 130.),
        (1.25e-12, 13., 1.2e-12, 1.3e-12),
    ] {
        for sign in [1., -1.] {
            assert_eq!(
                round("ROUND", sign * tie.next_down(), places),
                Some(sign * lower)
            );
            assert_eq!(round("ROUND", sign * tie, places), Some(sign * upper));
            assert_eq!(
                round("ROUND", sign * tie.next_up(), places),
                Some(sign * upper)
            );
        }
    }
    for (name, n, expected) in [
        ("CEILING", 0.3, 0.3),
        ("CEILING", 0.3_f64.next_up(), 0.4),
        ("FLOOR", 0.3, 0.3),
        ("FLOOR", 0.3_f64.next_down(), 0.2),
        ("MROUND", 0.35, 0.4),
    ] {
        assert_eq!(
            evaluate(name, &[Number(n), Number(0.1)]),
            Some(Ok(Number(expected)))
        );
    }
    assert_eq!(round("ROUNDUP", 1e-300, 2.), Some(0.01));
    assert_eq!(round("ROUND", 1.25e100, -99.), Some(1.3e100));
}

#[test]
fn centered_regression_preserves_small_residuals_and_predictions() {
    use crate::Value::Number;
    use crate::functions::evaluate;
    let row = |ns: &[f64]| {
        Value::Array(std::rc::Rc::new(vec![
            ns.iter().copied().map(Number).collect(),
        ]))
    };
    let xs = row(&[1., 2., 3., 4.]);
    // The residuals [0, 1, -2, 1] are orthogonal to both x and the constant.
    let ys = row(&[1e9, 2e9 + 1., 3e9 - 2., 4e9 + 1.]);
    let Some(Ok(Number(error))) = evaluate("STEYX", &[ys, xs]) else {
        panic!("missing standard error")
    };
    assert!((error - 3f64.sqrt()).abs() < 1e-13, "{error}");
    let xs = row(&[1e15, 1e15 + 1., 1e15 + 2.]);
    let ys = row(&[0., 3., 6.]);
    assert_eq!(
        evaluate("FORECAST.LINEAR", &[Number(1e15 + 0.5), ys, xs]),
        Some(Ok(Number(1.5)))
    );
}

#[test]
fn patterns_and_absolute_urls_never_call_the_host() {
    let host = Catalog::default();
    let run = |name: &str, input: &[&str]| {
        let args = input
            .iter()
            .map(|s| Value::Text((*s).into()))
            .collect::<Vec<_>>();
        crate::functions::eager(&host, name, &args)
    };
    for (url, expected) in [
        ("https://user:pass@example.com:443/a", true),
        ("https://münich.example", true),
        ("http://[::1]/", true),
        ("ftp://localhost/file", true),
        ("mailto:test@example.com", false),
        ("file:///path", false),
        ("//example.com/path", false),
        ("https://bad host/", false),
        ("https://example.test:65536", false),
    ] {
        assert_eq!(run("ISURL", &[url]), Ok(Value::Bool(expected)), "{url}");
    }
    for (pattern, input, expected) in [
        (r"^\d+$", "123", true),
        (r"^\d+$", "１２３", false),
        (r"^\w+$", "é", false),
        (r"(?i)é", "É", true),
        (r"\bcat\b", "cat!", true),
        (r"^\p{Greek}+$", "Ω", true),
        (r"\Q(a.b)\E", "(a.b)", true),
        (r"\Q(a.b)\E", "(axb)", false),
    ] {
        assert_eq!(
            run("REGEXMATCH", &[input, pattern]),
            Ok(Value::Bool(expected)),
            "{pattern}"
        );
    }
    assert_eq!(
        run("REGEXEXTRACT", &["bx", "(a)?b"]),
        Ok(Value::Text("".into()))
    );
    assert_eq!(run("REGEXEXTRACT", &["b", "a"]), Err("#N/A".into()));
    for (text, pattern, template, expected) in [
        ("a12", "a([0-9]+)", "$$:$&:$1a", "$:a12:12a"),
        ("aa", "a*", "x", "xx"),
        ("é🌍", "", "-", "-é-🌍-"),
        ("aaa", "^a", "x", "xaa"),
    ] {
        assert_eq!(
            run("REGEXREPLACE", &[text, pattern, template]),
            Ok(Value::Text(expected.into()))
        );
    }
    for invalid in ["[", "(?=X)", r"(.)\1", &"a".repeat(1025)] {
        assert_eq!(run("REGEXMATCH", &["x", invalid]), Err("#VALUE!".into()));
    }
    assert_eq!(
        run("REGEXREPLACE", &["ab", "a", "$2"]),
        Err("#VALUE!".into())
    );
    assert_eq!(
        run("REGEXREPLACE", &["aa", "a", &"🌍".repeat(8192)]),
        Err("#VALUE!".into())
    );
    assert_eq!(
        run("REGEXMATCH", &[&"a".repeat(32000), "a{400}"]),
        Err("#NUM!".into())
    );
}

#[test]
fn on_demand_edits_preserve_pending_dependencies_until_a_resize() {
    let host = Catalog::default();
    let mut sheet = Sheet::on_demand(None);
    sheet
        .begin(&packet(1, 4, &["1", "=A1*2", "=B1+1", "=PROBE(A1)"]), &host)
        .unwrap();
    for n in 1..32 {
        sheet.begin(&edit(1, 4, 0, &n.to_string()), &host).unwrap();
        assert_eq!(
            sheet.value(0, 2, &host),
            Ok(Value::Number(f64::from(n * 2 + 1)))
        );
        assert_eq!(sheet.pending(), 1);
    }
    assert_eq!(host.0.get(), 0);
    sheet.begin(&edit(2, 5, 9, "=C1+D1"), &host).unwrap();
    assert_eq!(sheet.value(1, 4, &host), Ok(Value::Number(94.)));
    assert_eq!(host.0.get(), 1);
    assert_eq!(sheet.pending(), 0);
}

#[test]
fn excel_formats_distinguish_masks_and_preserve_the_1900_leap_day() {
    use crate::functions::formats::MaskKind;
    use crate::functions::formats::mask_kind;
    use crate::functions::formats::number;
    for (code, expected) in [
        ("[h]:mm:ss", MaskKind::Time),
        ("mm:ss", MaskKind::Time),
        ("mmmm", MaskKind::Calendar),
        ("dd/mm/yyyy", MaskKind::Calendar),
        ("0.0 \"days\"", MaskKind::Number),
        ("[Red](0.00)", MaskKind::Number),
        ("[>=10]0;0.0", MaskKind::Number),
        ("@", MaskKind::Number),
        ("hello", MaskKind::Invalid),
        ("0.0.0", MaskKind::Invalid),
        ("[Red", MaskKind::Invalid),
        ("ss.0000000000", MaskKind::Invalid),
    ] {
        assert_eq!(mask_kind(code), expected, "{code}");
    }
    for (code, value, expected) in [
        ("000", 7., "007"),
        ("0.00", 1.125, "1.13"),
        ("0.00", 1.005, "1.01"),
        ("0.00", -2.675, "-2.68"),
        ("0.00%", 0.01005, "1.01%"),
        ("0.00E+00", 1.005, "1.01E+00"),
        ("0.00;(0.00)", -1.005, "(1.01)"),
        ("0.0#", 1.005, "1.01"),
        (r#"0.00 "kg""#, 1.005, "1.01 kg"),
        ("h:mm AM/PM", 0.6125, "2:42 PM"),
        ("#,##0.00;[Red](#,##0.00)", -1234.5, "(1,234.50)"),
        ("yyyy-mm-dd", 60., "1900-02-29"),
        ("yyyy-mm-dd", 61., "1900-03-01"),
        ("[h]:mm:ss", 1.5, "36:00:00"),
        ("0.00E+00", 1234., "1.23E+03"),
    ] {
        assert_eq!(
            number(code, value, "", "").as_deref(),
            Some(expected),
            "{code}"
        );
    }
    assert_eq!(
        number("#,##0.00", 1234.5, ",.", "").as_deref(),
        Some("1.234,50")
    );
    assert_eq!(number(&"0".repeat(1025), 1., "", ""), None);
}

#[test]
fn currency_fraction_and_clock_strings_share_the_worksheet_calendar() {
    use crate::Value::Number;
    use crate::Value::Text;
    let run = |name, s: &str| crate::functions::eager(&Catalog::default(), name, &[Text(s.into())]);
    for (name, s, expected) in [
        ("VALUE", "($1,234.50)", -1234.5),
        ("VALUE", "25%", 0.25),
        ("VALUE", "2 1/4", 2.25),
        ("VALUE", "1.2e3", 1200.),
        ("VALUE", "2024-02-29T12:00", 45351.5),
        ("DATEVALUE", "March 15, 2026", 46096.),
        ("DATEVALUE", "29-Feb-24", 45351.),
        ("DATEVALUE", "2/29/1900", 60.),
        ("TIMEVALUE", "12:00 AM", 0.),
        ("TIMEVALUE", "6:00 PM", 0.75),
    ] {
        assert_eq!(run(name, s), Ok(Number(expected)), "{s}");
    }
    for s in [
        "1,2,3",
        "1,00",
        "--1",
        "2024-02-30",
        "25:60",
        "0:00 PM",
        "2 1/0",
        "",
    ] {
        assert_eq!(run("VALUE", s), Err("#VALUE!".into()), "{s}");
    }
}
