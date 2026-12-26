#!/usr/bin/env python3
"""Create a separate, compact River v3 graph. Requires the Python onnx package.

Verify before use:
  python tests/verify_onnx.py build/river_test .local/models/river-compact.onnx \
      --reference .local/models/river.onnx
"""
import argparse
import hashlib
from pathlib import Path

import onnx
from onnx import TensorProto, checker, helper


def compact(source):
    if hashlib.sha256(source).hexdigest() != "6477e8e723ae38543c3f6135b77e55a8742da15f7e855ba187c792bb7ca98ad5":
        raise ValueError("expected the pinned River v3 ONNX graph")
    model = onnx.load_model_from_string(source)
    graph = model.graph
    nodes = []
    graph.initializer.append(helper.make_tensor("zero_index", TensorProto.INT64, [1], [0]))
    graph.initializer.append(helper.make_tensor("one_token", TensorProto.INT64, [1], [1]))
    embeddings = "/Add_11_output_0"
    mask = "/Concat_5_output_0"
    for node in graph.node:
        if node.name == "/blocks/layers.0/norm1/LayerNormalization":
            # Remove only columns masked in EVERY row. Their attention weight
            # is zero at every layer. Positional encodings were already added,
            # so removing unrevealed board slots preserves history positions.
            nodes.extend([
                helper.make_node("Not", [mask], ["valid"]),
                helper.make_node("Cast", ["valid"], ["valid_i"], to=TensorProto.INT64),
                helper.make_node("ReduceSum", ["valid_i", "zero_index"], ["counts"], keepdims=0),
                helper.make_node("NonZero", ["counts"], ["columns_2d"]),
                helper.make_node("Squeeze", ["columns_2d", "zero_index"], ["columns"]),
                helper.make_node("Gather", [embeddings, "columns"], ["short_seq"], axis=1),
                helper.make_node("Gather", [mask, "columns"], ["short_mask"], axis=1),
            ])
        for i, operand in enumerate(node.input):
            if operand == embeddings:
                node.input[i] = "short_seq"
            if operand == mask:
                node.input[i] = "short_mask"
        # Every head reads only token 0 in the final layer. Preserve all
        # keys/values, but remove unread queries and their residual/FFN rows.
        if node.name in ("/blocks/layers.5/Transpose", "/blocks/layers.5/Add_1"):
            name = "last_query" if node.op_type == "Transpose" else "last_residual"
            nodes.append(helper.make_node("Gather", [node.input[0], "zero_index"], [name], axis=1))
            node.input[0] = name
        if node.name == "/blocks/layers.5/Concat_2":
            node.input[1] = "one_token"
        nodes.append(node)
    del graph.node[:]
    graph.node.extend(nodes)
    checker.check_model(model, full_check=True)
    return model


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=Path(".local/models/river.onnx"))
    parser.add_argument("--output", type=Path, default=Path(".local/models/river-compact.onnx"))
    args = parser.parse_args()
    if args.input.resolve() == args.output.resolve():
        parser.error("use a separate output path")
    model = compact(args.input.read_bytes())
    onnx.save(model, args.output)
    print(args.output, hashlib.sha256(args.output.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
