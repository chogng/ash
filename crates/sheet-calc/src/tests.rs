use crate::Area;
use crate::Functions;
use crate::Result;
use crate::Sheet;
use crate::Value;
use crate::wire::Batch;
use std::cell::Cell;

#[derive(Default)]
struct Catalog(Cell<usize>);

impl Functions for Catalog {
    fn validate(&self, name: &str, _: usize) -> Result<()> {
        match name {
            "IF" | "IFERROR" | "PROBE" | "XLOOKUP" | "COUNTIF" | "COUNTIFS" => Ok(()),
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
    for value in values {
        bytes.extend((value.len() as u32).to_le_bytes());
        bytes.extend(value.as_bytes());
    }
    bytes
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
fn decimal_rounding_and_fixed_display_have_distinct_tie_rules() {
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
        (1.005, "0.00", "1.00"),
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
    use crate::functions::evaluate;
    for (year, month, day, serial) in [
        (1900., 1., 1., 1.),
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
    assert_eq!(evaluate("MONTH", &[Number(60.)]), Some(Ok(Number(3.))));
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
    assert!(!original.same_reference_layout(&parse("IF(A2,SUM(B1:C1)*2,0)")));
    assert!(!original.same_reference_layout(&parse("IF(A1,SUM(B1:C2)*2,0)")));
    assert!(!original.same_reference_layout(&parse("IF(A1,SUM(B1:C1)*2,D1)")));
    assert!(matches!(parse("ZZZZ999999"), crate::formula::Expr::Read(_)));
    for bad in ["AAAAA1", "A1000000", "A0", "A01", "A1B2", "A", "ß0"] {
        assert!(crate::formula::parse(bad, &Default::default(), &Catalog::default()).is_err());
    }
}
