use super::*;
#[test]
fn rectangles_cannot_select_names_external_references_or_oversized_ranges() {
    let area = Area::parse("Z3:AC5").unwrap();
    assert_eq!(area.name(), "Z3:AC5");
    assert!(area.contains(Area::parse("AA4").unwrap()));
    assert!(!area.contains(Area::parse("Z5:AC6").unwrap()));
    for s in [
        "A1:B2,C3",
        "Sheet1!A1",
        "[Other]A1",
        "A0",
        "A1:XFD1048576",
        "XFE1",
        "A1048577",
        "B2:A1",
        "A1:A1025",
        "A01",
    ] {
        assert!(Area::parse(s).is_none(), "{s}");
    }
}
#[test]
fn formulas_allow_only_local_arithmetic_and_aggregates() {
    for s in [
        "=SUM(A1:B5)",
        "=ROUND(AVERAGE(A1,A2)*1.5,2)",
        "=-2+10%",
        "=A1+B1",
    ] {
        assert!(edits::formula(s), "{s}");
    }
    for s in [
        "=LOG10(A1)",
        "=A1(2)",
        "=SUM()",
        "=INDIRECT(A1)",
        "=A1 A2",
        "=A1:",
        "=A1:B2:C3",
        "=SUM(!A1)",
        "=A1+",
        "=XFE1",
        "=ROUND(A1)",
        "=1.2.3",
        "=Sheet2!A1",
        "=SUM([file.xlsx]A1)",
    ] {
        assert!(!edits::formula(s), "{s}");
    }
}
